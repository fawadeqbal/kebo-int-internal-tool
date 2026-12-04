import type {
  DevCheck,
  DevDeploy,
  DevService,
} from "@kebo/shared";
import { BACKUP_MAX_AGE_HOURS, offsiteGoodAt, type BackupStatus, type RestoreStatus } from "./server-health";
import { OPEN_PORTS } from "./dev-tools-more";
import { type ServerStatus, STALE_MINUTES, HOUR, DAY, pct, gb, plural, dayText, msText, upFor, agoShort } from "./dev-status";

export interface CheckInput {
  now: Date;
  status: ServerStatus | null;
  services: DevService[];
  /** CPU over the last 15 minutes, on average. */
  cpu15: number | null;
  backup: BackupStatus | null;
  database: { ok: boolean; connections: number | null; maxConnections: number | null };
  ownDomains: { connected: number; lost: number; waiting: number };
  lastDeploy: DevDeploy | null;
  /** The last 15 minutes. */
  speed?: { requests: number; slowMs: number | null; typicalMs: number | null };
  /** Server errors in the last hour; open errors seen in the last 24 hours. */
  errors?: { lastHour: number; open24h: number };
  /** The outside watcher's last check (null: never). */
  outsideAt?: string | null;
  /** Emails and phone notifications today. */
  deliveries?: { email: { sent: number; failed: number }; push: { sent: number; failed: number } };
  /** The monthly restore test (null: not run yet). */
  restore?: RestoreStatus | null;
  /** The Security tab's checks, shown as one. */
  security?: DevCheck[];
}

/** No check from outside for this long: the watcher stopped, or the site could not be reached. */
export const OUTSIDE_LATE_MINUTES = 45;

/**
 * Everything watched, each fine (ok), for this week (warn), for now (bad), or not set up (off),
 * with one line on what it is now and what to do when it needs you.
 */
export function buildChecks(i: CheckInput): DevCheck[] {
  const out: DevCheck[] = [];
  const s = i.status;
  const age = s ? (i.now.getTime() - Date.parse(s.at)) / 60000 : Infinity;
  const svc = (key: string) => i.services.find((x) => x.key === key);
  const service = (lane: DevCheck["lane"], key: string, name: string): DevCheck => {
    const x = svc(key);
    if (!x) return { key, lane, name, line: s ? "not found on the server" : "not checked yet", level: s ? "bad" : "off", tab: "services" };
    return {
      key,
      lane,
      name,
      line: x.status === "Running" ? `running for ${upFor(x.startedAt, i.now)}` : x.status.toLowerCase(),
      level: x.level,
      tab: "services",
      fix: x.level === "ok" ? undefined : `See ${name} in Services: its live log says why.`,
    };
  };

  // Addresses
  out.push(service("addresses", "proxy", "Address server"));
  const certs = s?.certificates ?? null;
  if (!certs?.length)
    out.push({ key: "certs", lane: "addresses", name: "Certificates", line: "not checked yet", level: "off", tab: "picture" });
  else {
    const bad = certs.filter((c) => !c.ok);
    const ends = certs
      .filter((c) => c.ok && c.endsAt)
      .map((c) => c.endsAt!)
      .sort();
    const days = ends.length ? Math.floor((Date.parse(ends[0]!) - i.now.getTime()) / DAY) : null;
    out.push({
      key: "certs",
      lane: "addresses",
      name: "Certificates",
      line: bad.length ? `${bad[0]!.host}: could not check` : `${certs.length} · first ends ${dayText(ends[0]!)}`,
      level: bad.length || (days !== null && days < 3) ? "bad" : days !== null && days < 14 ? "warn" : "ok",
      tab: "picture",
      fix: bad.length
        ? "Open the address in a browser; if it fails, see the Address server's live log."
        : days !== null && days < 14
          ? "Caddy renews them by itself: see the Address server's log if it does not."
          : undefined,
    });
  }
  const d = i.ownDomains;
  out.push({
    key: "domains",
    lane: "addresses",
    name: "Companies' own domains",
    line:
      d.connected + d.lost + d.waiting === 0
        ? "none yet"
        : `${d.connected} connected${d.lost ? ` · ${d.lost} lost` : ""}${d.waiting ? ` · ${d.waiting} waiting` : ""}`,
    level: d.lost ? "warn" : d.connected ? "ok" : "off",
    tab: "picture",
    fix: d.lost ? "A company's domain no longer points here: see its company page, Address." : undefined,
  });

  // Server
  if (i.security?.length) {
    const needs = i.security.filter((c) => c.level === "warn" || c.level === "bad");
    out.push({
      key: "security",
      lane: "server",
      name: "Security",
      line: needs.length ? needs.map((c) => c.name.toLowerCase()).join(", ") : "nothing to look at",
      level: needs.some((c) => c.level === "bad") ? "bad" : needs.length ? "warn" : "ok",
      tab: "security",
      fix: needs.length ? "See Security." : undefined,
    });
  }
  if (!s)
    out.push({
      key: "status",
      lane: "server",
      name: "Server status",
      line: "not set up yet",
      level: "off",
      tab: "picture",
      fix: "The next deploy installs it (deploy/server/install.sh).",
    });
  else if (age > STALE_MINUTES)
    out.push({
      key: "status",
      lane: "server",
      name: "Server status",
      line: `last written ${Math.round(age)} min ago`,
      level: "bad",
      tab: "picture",
      fix: "On the server: sudo systemctl status kebo-status.timer",
    });
  if (s) {
    const cpu = i.cpu15 ?? s.cpu?.percent ?? null;
    out.push({
      key: "cpu",
      lane: "server",
      name: "CPU",
      line: cpu === null ? "not known" : `${pct(cpu)} · ${plural(s.host?.cores ?? 0, "core")}`,
      level: cpu === null ? "off" : cpu >= 90 ? "bad" : cpu >= 75 ? "warn" : "ok",
      tab: "picture",
      fix: cpu !== null && cpu >= 75 ? "Busy for 15 minutes: see which service uses it in Services." : undefined,
    });
    const m = s.memory;
    out.push({
      key: "memory",
      lane: "server",
      name: "Memory",
      line: m ? `${gb(m.usedMb / 1024)} of ${gb(m.totalMb / 1024)}` : "not known",
      level: !m ? "off" : m.percent >= 95 ? "bad" : m.percent >= 85 ? "warn" : "ok",
      tab: "services",
      fix: m && m.percent >= 85 ? "Almost full: see which service uses it in Services." : undefined,
    });
    const k = s.disk;
    out.push({
      key: "disk",
      lane: "server",
      name: "Disk",
      line: k ? `${pct(k.percent)} full · ${gb(k.freeGb)} free` : "not known",
      level: !k ? "off" : k.percent >= 90 ? "bad" : k.percent >= 80 ? "warn" : "ok",
      tab: "data",
      fix: k && k.percent >= 80 ? "See what uses the space in Disk, database and backups." : undefined,
    });
    const u = s.updates;
    if (!i.security?.length)
      out.push({
        key: "updates",
        lane: "server",
        name: "Updates",
        line: !u
          ? "not checked yet"
          : u.security
            ? `${plural(u.security, "security update")} waiting`
            : u.reboot
              ? "a restart is needed"
              : "up to date",
        level: !u ? "off" : u.security || u.reboot ? "warn" : "ok",
        tab: "picture",
        fix:
          u && (u.security || u.reboot)
            ? "On the server, at a quiet hour: sudo apt upgrade (or dnf upgrade), then sudo reboot."
            : undefined,
      });
    const extra = (s.ports ?? []).filter((p) => !OPEN_PORTS.includes(p));
    if (!i.security?.length)
      out.push({
        key: "ports",
        lane: "server",
        name: "Open ports",
        line: extra.length
          ? `${extra.join(", ")} open to the outside`
          : `only ${(s.ports ?? OPEN_PORTS).join(", ") || "none"}${s.firewall === "on" ? " · firewall on" : ""}`,
        level: extra.length ? "warn" : "ok",
        tab: "picture",
        fix: extra.length ? "Close what should not be reachable from the internet (firewall, or bind it to 127.0.0.1)." : undefined,
      });
  }

  // App
  out.push(service("app", "web", "Web"));
  const api = service("app", "api", "API");
  if (s?.api && !s.api.ok && age <= STALE_MINUTES)
    Object.assign(api, { line: "does not answer", level: "bad", fix: "See the API's live log in Services." });
  out.push(api);
  out.push(service("app", "worker", "Worker"));
  if (i.speed) {
    const sp = i.speed;
    out.push({
      key: "speed",
      lane: "app",
      name: "Speed",
      line:
        !sp.requests || sp.slowMs === null
          ? "no requests in the last 15 min"
          : `typical ${sp.typicalMs} ms · slowest 5% ${msText(sp.slowMs)}`,
      level: sp.slowMs === null ? "ok" : sp.slowMs >= 5000 ? "bad" : sp.slowMs >= 2000 ? "warn" : "ok",
      tab: "speed",
      fix: sp.slowMs !== null && sp.slowMs >= 2000 ? "Slow for 15 minutes: see the slowest pages in Speed and errors." : undefined,
    });
  }
  if (i.errors) {
    const e = i.errors;
    out.push({
      key: "errors",
      lane: "app",
      name: "Errors",
      line: e.lastHour
        ? `${plural(e.lastHour, "error")} in the last hour`
        : e.open24h
          ? `${plural(e.open24h, "kind")} open, seen today`
          : "none in 24 hours",
      level: e.lastHour >= 10 ? "bad" : e.lastHour || e.open24h ? "warn" : "ok",
      tab: "speed",
      fix: e.lastHour || e.open24h ? "See them in Speed and errors; Copy for Claude to get them fixed." : undefined,
    });
  }

  // Data
  const db = svc("db");
  const conn = i.database;
  const busy = conn.connections !== null && conn.maxConnections ? conn.connections / conn.maxConnections : 0;
  out.push({
    key: "db",
    lane: "data",
    name: "Database",
    line: !conn.ok
      ? "not answering"
      : conn.connections !== null
        ? `${conn.connections} of ${conn.maxConnections} connections`
        : "answering",
    level: !conn.ok ? "bad" : (db && db.level !== "ok") || busy >= 0.8 ? "warn" : "ok",
    tab: "data",
    fix: !conn.ok
      ? "See the Database's live log in Services."
      : busy >= 0.8
        ? "Almost every connection is in use: see the API's log."
        : undefined,
  });
  out.push(service("data", "minio", "Files"));
  if (i.restore !== undefined) {
    const r = i.restore;
    out.push({
      key: "restore",
      lane: "data",
      name: "Restore test",
      line: !r ? "not run yet: once a month" : r.ok ? `worked ${dayText(r.at)}` : "failed",
      level: !r ? "off" : r.ok ? "ok" : "bad",
      tab: "jobs",
      fix: r && !r.ok ? `${r.message ?? "See the Backup's live log"}. A backup that cannot be put back is no backup.` : undefined,
    });
  }
  const b = i.backup;
  const goodAge = b?.lastGoodAt ? (i.now.getTime() - Date.parse(b.lastGoodAt)) / HOUR : Infinity;
  out.push({
    key: "backup",
    lane: "data",
    name: "Backup",
    line: !b
      ? "none recorded yet"
      : b.lastGoodAt
        ? `last good ${agoShort(b.lastGoodAt, i.now)}${b.ok ? "" : " · last try failed"}`
        : "never worked",
    level: !b ? (s ? "warn" : "off") : goodAge > BACKUP_MAX_AGE_HOURS ? "bad" : b.ok ? "ok" : "warn",
    tab: "data",
    fix: !b || goodAge > BACKUP_MAX_AGE_HOURS || !b.ok ? "See the Backup's live log in Services, and docs/restore.md." : undefined,
  });
  const off = b?.offsite ?? null;
  const offAt = b ? offsiteGoodAt(b) : null;
  out.push({
    key: "offsite",
    lane: "data",
    name: "Off-site copy",
    line:
      off === "ok"
        ? "made with the last backup"
        : off === "failed"
          ? "failed"
          : off === "pending"
            ? `not made by the last backup run${offAt ? ` · last made ${agoShort(offAt, i.now)}` : ""}`
            : off === "off"
              ? "off: backups are on this server only"
              : "not known yet",
    level: off === "ok" ? "ok" : off === "failed" ? "bad" : off === "off" || off === "pending" ? "warn" : "off",
    tab: "data",
    fix:
      off === "off"
        ? "Set it up: deploy/server/enable-offsite.sh (docs/restore.md)."
        : off === "failed"
          ? "See the Backup's live log in Services."
          : undefined,
  });

  // Outside services
  if (i.outsideAt !== undefined) {
    const late = i.outsideAt ? (i.now.getTime() - Date.parse(i.outsideAt)) / 60000 : null;
    out.push({
      key: "outside",
      lane: "outside",
      name: "Outside watcher",
      line: late === null ? "no check from outside yet" : `checked ${agoShort(i.outsideAt!, i.now)} from GitHub`,
      level: late === null ? "off" : late > OUTSIDE_LATE_MINUTES ? "warn" : "ok",
      tab: "speed",
      fix:
        late === null
          ? "GitHub Actions › Watch the site checks every 5 minutes once it runs on main."
          : late > OUTSIDE_LATE_MINUTES
            ? "No check from outside lately: see GitHub Actions › Watch the site (it emails you when the site is down)."
            : undefined,
    });
  }
  if (i.deliveries) {
    for (const [key, name, d] of [
      ["email", "Email sending", i.deliveries.email],
      ["push", "Phone notifications", i.deliveries.push],
    ] as const) {
      const all = d.sent + d.failed;
      out.push({
        key,
        lane: "outside",
        name,
        line: all ? `${d.sent} today${d.failed ? ` · ${d.failed} not delivered` : ""}` : "none sent today",
        // One mailbox full now and then is normal: warn from 5 not delivered or 5% of them.
        level: all >= 5 && d.failed / all >= 0.2 ? "bad" : d.failed >= 5 || (all && d.failed / all >= 0.05) ? "warn" : "ok",
        tab: "jobs",
        fix: d.failed >= 5 || (all && d.failed / all >= 0.05) ? "See why in Jobs and emails." : undefined,
      });
    }
  }
  const dep = i.lastDeploy;
  out.push({
    key: "deploys",
    lane: "outside",
    name: "Deploys",
    line: dep ? `${dep.ok ? "last" : "failed"}: ${dep.commit} · ${agoShort(dep.at, i.now)}` : "none recorded yet",
    level: !dep ? "off" : dep.ok ? "ok" : "warn",
    tab: "picture",
    fix: dep && !dep.ok ? "The previous version still runs. See the deploy's log in GitHub Actions." : undefined,
  });
  return out;
}
