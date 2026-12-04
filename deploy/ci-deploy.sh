#!/usr/bin/env bash
# Deploys RFQ Desk on the server. Run by GitHub Actions (.github/workflows/deploy.yml) over SSH, or by hand:
#   cd /opt/kebo-desk && bash deploy/ci-deploy.sh             the latest commit of main
#   cd /opt/kebo-desk && bash deploy/ci-deploy.sh <commit>    that commit of main (e.g. to go back to it)
#
# The Actions key in ~opc/.ssh/authorized_keys may only run this, through a
# forced command that first brings /opt/kebo-desk up to main:
#   command="cd /opt/kebo-desk && git fetch -q origin main && git merge --ff-only -q origin/main && exec bash deploy/ci-deploy.sh",no-port-forwarding,no-X11-forwarding,no-agent-forwarding,no-pty ssh-ed25519 AAAA… github-actions@kebo-desk
# The workflow sends the commit CI passed for as the SSH command (SSH_ORIGINAL_COMMAND): exactly that
# commit is deployed, if it is on main; anything else is refused. One older than the commit already
# deployed (CI runs that finish out of order) is skipped, unless it is sent as "<commit> --older-ok"
# (Run workflow with a commit: going back on purpose).
#
# The site keeps running the previous version until step 5:
#   1. tag the running images :previous
#   2. build the new images (a failed build changes nothing)
#   3. copy the database (backups/pre-deploy-*.sql.gz, the last 10 kept), and try this deploy's new
#      migrations on that copy (restored into a scratch database). If they fail there: stop, with
#      the real database untouched
#   4. apply the migrations with the new image, in a one-off container. If they fail: stop, leave
#      the old containers running, and print how to recover
#   5. start the new containers and wait until they are healthy. If they are not: start the
#      :previous images again, and fail
#   6. post the ledger (what is not posted yet) and check it; printed, never fails the deploy
# The API also applies migrations when it starts (a no-op after step 4; for a deploy by hand).
set -euo pipefail

APP_DIR="${KEBO_DESK_DIR:-/opt/kebo-desk}"
STATE="$HOME/kebo-deployed-commit"
LOG="$HOME/kebo-deploys.log"
# The services whose images are built here (the worker runs the api image).
BUILT=(api web backup)

dc() { sudo docker compose "$@"; }

# This script's output is the deploy log, which GitHub Actions shows to anyone (the repository is public). What can
# hold a company's data (container logs, a database error's row values, the ledger's lines per company) is kept in a
# file on the server, and only its name is printed.
PRIVATE_DIR="$HOME/kebo-deploy-private"
private_file() {
  install -d -m 700 "$PRIVATE_DIR"
  echo "$PRIVATE_DIR/$(date +%Y%m%d-%H%M%S)-$1.log"
}
# Runs a command, keeping its whole output in a private file and printing it without the lines a database error
# uses for a row's values (DETAIL: Failing row contains (…), Key (…)=(…)). Its status is the command's.
without_row_values() {
  local f rc
  f=$(private_file "$1")
  shift
  "$@" 2>&1 | tee "$f" | sed -E '/^[[:space:]]*(DETAIL|HINT|CONTEXT|WHERE|QUERY|NOTICE|LINE [0-9]+):|Failing row contains|Key \(/d'
  rc=${PIPESTATUS[0]}
  [ "$rc" -eq 0 ] || say "the whole output, with the values left out above: $f (on the server)"
  return "$rc"
}
say() { echo "[deploy] $*"; }
die() {
  echo "[deploy] ERROR: $*" >&2
  exit 1
}
short() { git rev-parse --short "$1"; }
# Whether a service's container is running. (Not "| grep -q": with pipefail, grep stopping early
# can fail the pipeline.)
running() { [[ $'\n'"$(dc ps --status running --services)"$'\n' == *$'\n'"$1"$'\n'* ]]; }

# Puts the working tree at a commit: on the branch main when it is main's latest, else detached.
checkout() {
  if [ "$1" = "$(git rev-parse origin/main)" ] && git show-ref -q --verify refs/heads/main; then
    git checkout -q main
    git merge --ff-only -q origin/main
  else
    git checkout -q --detach "$1"
  fi
}

# The commit running now: recorded by the last deploy (or found in the deploy log).
deployed_commit() {
  local c=""
  [ -s "$STATE" ] && c=$(<"$STATE")
  [ -n "$c" ] || c=$(awk '$2 == "deployed" { c = $3 } END { print c }' "$LOG" 2>/dev/null || true)
  if [ -n "$c" ]; then git rev-parse -q --verify "$c^{commit}" 2>/dev/null || true; fi
}

# The running images, tagged :previous (only this app's: kebo-desk-*).
tag_previous() {
  local svc cid ref
  for svc in "${BUILT[@]}"; do
    cid=$(dc ps -q "$svc" 2>/dev/null | head -n 1)
    [ -n "$cid" ] || continue
    ref=$(sudo docker inspect -f '{{.Config.Image}}' "$cid")
    case "$ref" in kebo-desk-*) ;; *) continue ;; esac
    sudo docker tag "$(sudo docker inspect -f '{{.Image}}' "$cid")" "${ref%:*}:previous"
    TAGGED+=("$ref")
    say "running $svc image kept as ${ref%:*}:previous"
  done
}

# Back to the previous images and the previous commit's files (after a failure).
restore_previous() {
  local ref
  for ref in ${TAGGED[@]+"${TAGGED[@]}"}; do sudo docker tag "${ref%:*}:previous" "$ref"; done
  if [ -n "$DEPLOYED" ]; then checkout "$DEPLOYED"; fi
}

# The database copied to backups/pre-deploy-<date>-<commit>.sql.gz (COPY), checked; the last 10 kept.
# Each step is checked here: set -e does not apply inside a function called with ||.
copy_database() {
  COPY=""
  if ! running db; then dc up -d --no-build --wait db || return 1; fi
  local copy
  copy="backups/pre-deploy-$(date +%Y%m%d-%H%M%S)-$(short HEAD).sql.gz"
  sudo mkdir -p backups || return 1
  dc exec -T db pg_dump -U kebo --no-owner kebo | gzip | sudo tee "$copy.tmp" >/dev/null || return 1
  sudo gzip -t "$copy.tmp" && sudo mv "$copy.tmp" "$copy" || return 1
  COPY=$copy
  say "database copied to $COPY"
  sudo sh -c 'ls -1t backups/pre-deploy-*.sql.gz | tail -n +11 | xargs -r rm -f'
}

# The new migrations tried on the copy before they touch the real database: the copy is restored into a
# scratch database (kebo_rehearsal) and the new image migrates that. Skipped when no migration is new.
# Each step is checked here: set -e does not apply inside a function called with ||.
rehearse_migrations() {
  local scratch=kebo_rehearsal applied new last
  applied=$(dc exec -T db psql -U kebo -d kebo -Atc "select migration_name from _prisma_migrations where finished_at is not null" 2>/dev/null) || applied=""
  new=$(comm -23 <(ls packages/database/prisma/migrations | grep -v '\.toml$' | sort) <(sort <<<"$applied")) || return 1
  if [ -z "$applied" ] || [ -z "$new" ]; then
    say "no new migration to try on the copy"
    return 0
  fi
  say "trying on a copy of the database: $(tr '\n' ' ' <<<"$new")"
  dc exec -T db psql -q -U kebo -d postgres -v ON_ERROR_STOP=1 \
    -c "drop database if exists $scratch" -c "create database $scratch" -c "alter database $scratch set timezone to 'UTC'" || return 1
  # Its errors would quote the copy's rows: kept on the server.
  sudo gunzip -c "$COPY" | dc exec -T db psql -q -U kebo -d "$scratch" -v ON_ERROR_STOP=1 >/dev/null 2>>"$(private_file restore-copy)" || return 1
  without_row_values rehearsal dc run --rm --no-deps -T --name "kebo-desk-rehearse-$(date +%s)" api sh -c \
    "cd /app/packages/database && DATABASE_URL=\"\${DATABASE_URL%/*}/$scratch\" npx prisma migrate deploy" || return 1
  # They ran on the copy, not somewhere else: its newest migration is the newest one here.
  last=$(dc exec -T db psql -U kebo -d "$scratch" -Atc "select migration_name from _prisma_migrations where finished_at is not null order by 1 desc limit 1") || return 1
  [ "$last" = "$(tail -n 1 <<<"$new")" ] || return 1
  dc exec -T db psql -q -U kebo -d postgres -c "drop database if exists $scratch" || true
  say "the new migrations ran on the copy"
}

migration_failed() {
  local failed
  failed=$(dc exec -T db psql -U kebo -d kebo -Atc \
    "select string_agg(migration_name, ', ') from _prisma_migrations where finished_at is null and rolled_back_at is null" 2>/dev/null || true)
  restore_previous
  cat >&2 <<EOF

[deploy] ERROR: the database migrations of $(short "$TARGET") failed (the error is above).
Nothing was restarted: the site still runs the previous version${DEPLOYED:+ ($(short "$DEPLOYED"))}, and the
files here are back at it. It can restart (it starts with a warning about the failed migration),
but no deploy can apply migrations until the failed one is dealt with.

Failed migration: ${failed:-none recorded (it failed before it started)}

Undo it: a migration can stop half-way, so put the database back as it was before this deploy:
  cd $APP_DIR
  sudo docker compose stop web worker api
  sudo docker compose exec -T db psql -U kebo -d kebo -v ON_ERROR_STOP=1 -c "drop schema public cascade" -c "create schema public"
  gunzip -c ${COPY:-backups/pre-deploy-<latest>.sql.gz} | sudo docker compose exec -T db psql -q -U kebo -d kebo -v ON_ERROR_STOP=1
  sudo docker compose start api worker web
(Only if you are sure none of it was applied, instead mark it as rolled back:
  sudo docker compose run --rm --no-deps api sh -c "cd /app/packages/database && npx prisma migrate resolve --rolled-back <name>")
Then fix it in a NEW migration (never edit one that was applied anywhere) and deploy again.
More: docs/restore.md.
EOF
}

main() {
  cd "$APP_DIR"
  # One deploy at a time, even if two are started by hand.
  exec 9>/tmp/kebo-desk-deploy.lock
  flock -w 1800 9

  local request="" from_ssh="" logs=""
  if [ -n "${SSH_ORIGINAL_COMMAND-}" ]; then
    request=$SSH_ORIGINAL_COMMAND
    from_ssh=1
  elif [ -n "${1-}" ]; then
    request=$1
  fi
  git fetch -q origin main
  if [ -n "$request" ]; then
    # "<commit>", or "<commit> --older-ok" to go back to an older one (Run workflow with a commit).
    [[ $request =~ ^([0-9a-f]{7,40})(\ --older-ok)?$ ]] || die "refused: \"$request\" is not a commit id"
    request=${BASH_REMATCH[1]}
    if [ -n "${BASH_REMATCH[2]}" ]; then from_ssh=""; fi
    TARGET=$(git rev-parse -q --verify "$request^{commit}") || die "refused: commit $request is not known here (not on main?)"
    git merge-base --is-ancestor "$TARGET" origin/main || die "refused: commit $request is not on main"
  else
    TARGET=$(git rev-parse origin/main)
  fi
  DEPLOYED=$(deployed_commit)
  if [ -n "$from_ssh" ] && [ -n "$DEPLOYED" ] && [ "$DEPLOYED" != "$TARGET" ] && git merge-base --is-ancestor "$TARGET" "$DEPLOYED"; then
    say "$(short "$DEPLOYED") is already deployed and newer than $(short "$TARGET"): nothing to do"
    checkout "$DEPLOYED"
    return 0
  fi
  checkout "$TARGET"
  say "deploying $(git log -1 --format='%h %s')${DEPLOYED:+ (running now: $(short "$DEPLOYED"))}"

  # 1. The running images, to come back to (from the containers, so a half-finished build changes nothing).
  TAGGED=()
  tag_previous

  # 2. Build. A failure here leaves everything running as it was.
  dc build || {
    restore_previous
    die "the build failed: nothing was changed"
  }

  # 3. The database as it is just before this deploy's migrations (after the build, so nothing
  # entered while it built is missing from the copy).
  copy_database || {
    restore_previous
    die "could not copy the database: nothing was changed"
  }

  # The new migrations on the copy first: one that cannot run on the real data stops the deploy here.
  rehearse_migrations || {
    restore_previous
    die "the new migrations failed on a copy of the database (the error is above): the real database was not touched and nothing was restarted. The copy they failed on is the database kebo_rehearsal (dropped at the next deploy)."
  }

  # 4. Migrations with the new image while the old containers keep serving.
  say "applying the database migrations"
  # Its own name: the api service may have a fixed container_name (deploy/compose.shared-proxy.yml).
  if ! without_row_values migrate dc run --rm --no-deps -T --name "kebo-desk-migrate-$(date +%s)" api sh -c "cd /app/packages/database && npx prisma migrate deploy"; then
    migration_failed
    exit 1
  fi

  # 5. The new containers.
  if ! dc up -d --no-build --wait --wait-timeout 900; then
    say "the new containers are not healthy:"
    dc ps --format '{{.Service}}: {{.Status}}' || true
    logs=$(private_file containers)
    dc logs --tail 200 api worker web >"$logs" 2>&1 || true
    say "their last log lines: $logs (on the server)"
    if [ ${#TAGGED[@]} -eq 0 ]; then die "nothing was running before, so there is nothing to go back to"; fi
    say "starting the previous version again"
    restore_previous
    if dc up -d --no-build --wait --wait-timeout 600; then
      say "the previous version${DEPLOYED:+ ($(short "$DEPLOYED"))} runs again."
    else
      say "the previous version is not healthy either: see sudo docker compose ps / logs"
    fi
    say "this deploy's migrations stay applied; to undo them too, restore ${COPY:-the pre-deploy copy} (docs/restore.md)."
    echo "$(date -Is) FAILED $(short "$TARGET"), back on ${DEPLOYED:+$(short "$DEPLOYED")}" >>"$LOG"
    record_deploy false
    exit 1
  fi
  dc ps --format '{{.Service}}: {{.Status}}'
  # The images this rebuild replaced are now unnamed leftovers: remove them (never a used one, never :previous).
  sudo docker image prune -f >/dev/null || true
  echo "$TARGET" >"$STATE"
  echo "$(date -Is) deployed $(short "$TARGET")" >>"$LOG"
  say "deployed $(short "$TARGET")"
  record_deploy true
  ledger_step
  server_setup
}

# 6. The ledger (docs/ledger.md): every record not posted as it stands is posted (the first deploy with the ledger
# posts everything, later ones nothing), then it is checked against today's figures. Printed here; never fails the
# deploy (the API also posts a ledger never posted when it starts, and the worker checks it every night).
ledger_step() {
  [ -f apps/api/src/cli/ledger.ts ] || return 0
  # A version whose ledger.js prints each company's lines (before --no-amounts; a deploy going back to one): not here.
  if ! grep -q -- --no-amounts apps/api/src/cli/ledger.ts; then
    say "the ledger: not run here (this version's ledger.js prints each company's figures); the API posts it when it starts, the worker checks it every night"
    return 0
  fi
  say "the ledger: posting what is not posted yet"
  if ! timeout 1200 sudo docker compose exec -T api node apps/api/dist/cli/ledger.js rebuild --all --no-amounts; then
    say "WARNING: the ledger was not posted completely; it is posted again on the next start or deploy (docs/ledger.md)"
    return 0
  fi
  say "the ledger against today's figures"
  # --no-amounts: totals and how many of each kind differ, never whose or by how much (a company's balances).
  # Which and by how much: ledger.js check --all, on the server.
  timeout 600 sudo docker compose exec -T api node apps/api/dist/cli/ledger.js check --all --no-amounts ||
    say "WARNING: the ledger differs from today's figures (above): see docs/ledger.md"
}

# The deploy, for Dev tools (Big picture: the version running and the last deploys): one line in
# backups/status/deploys.jsonl, the last 200 kept. Never fails the deploy.
record_deploy() {
  local file=backups/status/deploys.jsonl title
  title=$(git log -1 --format=%s "$TARGET" 2>/dev/null || true)
  command -v python3 >/dev/null || return 0
  sudo mkdir -p backups/status || return 0
  python3 -c 'import json,sys; print(json.dumps({"at": sys.argv[1], "commit": sys.argv[2], "title": sys.argv[3], "ok": sys.argv[4] == "true"}, separators=(",", ":")))' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(short "$TARGET")" "$title" "$1" | sudo tee -a "$file" >/dev/null || return 0
  sudo sh -c "tail -n 200 '$file' > '$file.tmp' && chmod 644 '$file.tmp' && mv '$file.tmp' '$file'" || true
}

# The server's own pieces (deploy/server: the nightly Docker cleanup, the status every minute and the live
# logs for Dev tools), installed or
# updated when this commit's copy differs from the installed one. Never fails the deploy.
server_setup() {
  local changed=""
  cmp -s deploy/server/docker-cleanup.sh /usr/local/sbin/docker-cleanup.sh || changed=1
  cmp -s deploy/server/docker-cleanup.service /etc/systemd/system/docker-cleanup.service || changed=1
  cmp -s deploy/server/docker-cleanup.timer /etc/systemd/system/docker-cleanup.timer || changed=1
  systemctl is-enabled -q docker-cleanup.timer 2>/dev/null || changed=1
  cmp -s deploy/server/kebo-status.py /usr/local/sbin/kebo-status || changed=1
  cmp -s deploy/server/kebo-logs.py /usr/local/sbin/kebo-logs || changed=1
  for unit in kebo-status.service kebo-status.timer kebo-logs.service; do
    cmp -s "deploy/server/$unit" "/etc/systemd/system/$unit" || changed=1
  done
  systemctl is-enabled -q kebo-status.timer 2>/dev/null || changed=1
  [ -n "$changed" ] || return 0
  say "installing the server's pieces (deploy/server: cleanup, status, live logs)"
  if bash deploy/server/install.sh >/dev/null; then
    say "server pieces installed"
  else
    say "WARNING: could not install the server pieces: run bash deploy/server/install.sh by hand"
  fi
}

# One line: bash reads it whole before running it, so the checkout of another commit (which may
# change this file) cannot make it read the rest of a different script.
main "$@"; exit $?
