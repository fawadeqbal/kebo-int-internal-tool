import { readdir } from "node:fs/promises";
import path from "node:path";
import { BadRequestException, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type {
  DevDataView,
  DevDeploy,
  DevError,
  DevEvent,
  DevLogs,
  DevOverview,
  DevServicesView,
  DevSpeedView,
} from "@kebo/shared";
import { ENV, type Env } from "../config/env";
import { PrismaService } from "../database/prisma.service";
import { PlatformRoute } from "./platform-auth";
import { BACKUP_MAX_AGE_HOURS, offsiteGoodAt, readStatus, type BackupStatus, type RestoreStatus } from "./server-health";
import { OUTSIDE_ROUTE, PAGE_PREFIX, quantileMs, REQUEST_STEPS_MS } from "./watch";
import { DevToolsMoreService, OPEN_PORTS } from "./dev-tools-more";
import { type ServerStatus, type ServerEvent, infoOf, STALE_MINUTES, HOUR, DAY, readJsonl, servicesFrom, fullIn } from "./dev-status";
import { buildChecks } from "./dev-checks";
import { readLog } from "./dev-logs";
// What the dev-tools test takes from here.
export { logLine, readLog } from "./dev-logs";
export { buildChecks } from "./dev-checks";
export { type ServerStatus, servicesFrom, fullIn } from "./dev-status";

export { OPEN_PORTS };

/* ---------------------------------------------------------------- what deploy/server writes */

@Injectable()
export class DevToolsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
    private readonly more: DevToolsMoreService,
  ) {}

  private file(name: string) {
    return this.env.SERVER_STATUS_DIR ? path.join(this.env.SERVER_STATUS_DIR, name) : null;
  }

  private async status(): Promise<ServerStatus | null> {
    const f = this.file("server.json");
    if (!f) return null;
    const r = await readStatus<ServerStatus>(f);
    return r.state === "ok" ? r.value : null;
  }

  private async jsonl<T>(name: string, last?: number) {
    const f = this.file(name);
    return f ? readJsonl<T>(f, last) : [];
  }

  private async backup(): Promise<BackupStatus | null> {
    const f = this.file("last-status.json");
    if (!f) return null;
    const r = await readStatus<BackupStatus>(f);
    return r.state === "ok" ? r.value : null;
  }

  async logNames(): Promise<string[]> {
    const dir = this.env.LIVE_LOGS_DIR;
    if (!dir) return [];
    try {
      return (await readdir(dir)).filter((f) => /^[A-Za-z0-9_.-]+\.log$/.test(f)).map((f) => f.slice(0, -4));
    } catch {
      return [];
    }
  }

  private async database() {
    const db = this.prisma.platform;
    try {
      const [row] = await db.$queryRaw<
        { size: bigint; conns: number; max: number; hit: number | null; longest: number | null; version: string }[]
      >`select pg_database_size(current_database())::bigint as size,
               (select count(*)::int from pg_stat_activity where datname = current_database()) as conns,
               current_setting('max_connections')::int as max,
               (select round(100.0 * sum(blks_hit) / nullif(sum(blks_hit) + sum(blks_read), 0), 1)::float8 from pg_stat_database where datname = current_database()) as hit,
               (select coalesce(max(extract(epoch from now() - query_start)), 0)::float8 from pg_stat_activity
                 where state = 'active' and pid <> pg_backend_pid() and datname = current_database()) as longest,
               current_setting('server_version') as version`;
      const tables = await db.$queryRaw<{ name: string; rows: bigint; bytes: bigint }[]>`
        select s.relname as name, greatest(s.n_live_tup, c.reltuples::bigint, 0)::bigint as rows, pg_total_relation_size(s.relid)::bigint as bytes
        from pg_stat_user_tables s join pg_class c on c.oid = s.relid
        order by pg_total_relation_size(s.relid) desc limit 8`;
      return {
        ok: true,
        version: row!.version.split(" ")[0] ?? null,
        sizeMb: Math.round(Number(row!.size) / 1048576),
        connections: row!.conns,
        maxConnections: row!.max,
        cacheHit: row!.hit,
        longestQuerySec: row!.longest === null ? null : Math.round(row!.longest * 10) / 10,
        tables: tables.map((t) => ({ name: t.name, rows: Number(t.rows), mb: Math.round((Number(t.bytes) / 1048576) * 10) / 10 })),
      };
    } catch {
      return {
        ok: false,
        version: null,
        sizeMb: null,
        connections: null,
        maxConnections: null,
        cacheHit: null,
        longestQuerySec: null,
        tables: [],
      };
    }
  }

  private async ownDomains() {
    const rows = await this.prisma.platform.company.groupBy({ by: ["ownDomainStatus"], where: { ownDomain: { not: null } }, _count: true });
    const n = (s: string) => rows.find((r) => r.ownDomainStatus === s)?._count ?? 0;
    return { connected: n("connected"), lost: n("lost"), waiting: n("waiting") };
  }

  /** Each route's requests, server errors and answer times since a moment (the outside check apart). */
  async routeStats(since: Date) {
    const db = this.prisma.platform;
    const [counts, steps] = await Promise.all([
      db.$queryRaw<{ route: string; count: bigint; errors: bigint }[]>`
        select route, sum(count)::bigint as count, sum(errors)::bigint as errors from request_minutes where minute >= ${since} group by route`,
      db.$queryRaw<{ route: string; i: bigint; n: bigint }[]>`
        select route, u.i, sum(u.b)::bigint as n from request_minutes, unnest(buckets) with ordinality as u(b, i)
        where minute >= ${since} group by route, u.i`,
    ]);
    const buckets = new Map<string, number[]>();
    for (const r of steps) {
      const b = buckets.get(r.route) ?? new Array(REQUEST_STEPS_MS.length + 1).fill(0);
      b[Number(r.i) - 1] = Number(r.n);
      buckets.set(r.route, b);
    }
    const counted = counts.map((r) => ({ route: r.route, count: Number(r.count), errors: Number(r.errors), buckets: buckets.get(r.route) ?? [] }));
    // The API's answers; pages (how fast they showed in the browser) are counted apart.
    const routes = counted.filter((r) => r.route !== OUTSIDE_ROUTE && !r.route.startsWith(PAGE_PREFIX));
    const pages = counted.filter((r) => r.route.startsWith(PAGE_PREFIX)).map((r) => ({ ...r, route: r.route.slice(PAGE_PREFIX.length) }));
    const all = routes.reduce(
      (acc, r) => acc.map((v, k) => v + (r.buckets[k] ?? 0)),
      new Array(REQUEST_STEPS_MS.length + 1).fill(0) as number[],
    );
    return {
      routes,
      pages,
      requests: routes.reduce((a, r) => a + r.count, 0),
      errors: routes.reduce((a, r) => a + r.errors, 0),
      typicalMs: quantileMs(all, 0.5),
      slowMs: quantileMs(all, 0.95),
    };
  }

  private async outside() {
    const [row] = await this.prisma.platform.$queryRaw<{ last: Date | null; n: bigint }[]>`
      select max(minute) as last, coalesce(sum(count) filter (where minute >= now() - interval '24 hours'), 0)::bigint as n
      from request_minutes where route = ${OUTSIDE_ROUTE}`;
    return { lastAt: row?.last ? row.last.toISOString() : null, checks24h: Number(row?.n ?? 0) };
  }

  private async up(): Promise<{ percent: number | null; lastDown: string | null }> {
    const h = await this.jsonl<{ t: string; up?: boolean }>("history.jsonl", 7 * 1440);
    const seen = h.filter((x) => typeof x.up === "boolean");
    if (!seen.length) return { percent: null, lastDown: null };
    const down = seen.filter((x) => !x.up);
    return { percent: Math.round((1000 * (seen.length - down.length)) / seen.length) / 10, lastDown: down.at(-1)?.t ?? null };
  }

  async overview(now = new Date()): Promise<DevOverview> {
    const [status, events, history, backup, database, ownDomains, deploys, logs, warnings] = await Promise.all([
      this.status(),
      this.jsonl<ServerEvent>("events.jsonl", 2000),
      this.jsonl<{ t: string; cpu: number | null; mem: number | null }>("history.jsonl", 1440),
      this.backup(),
      this.database(),
      this.ownDomains(),
      this.jsonl<DevDeploy>("deploys.jsonl", 200),
      this.logNames(),
      this.prisma.platform.platformLog.findMany({
        where: { action: "server_warning", at: { gte: new Date(now.getTime() - 7 * DAY) } },
        orderBy: { at: "desc" },
        take: 50,
        select: { at: true, summary: true },
      }),
    ]);
    const today = new Date(now.toISOString().slice(0, 10));
    const [last24, quarter, lastHour, openErrors, outside, up, newErrors, deliveryRows, restore, security] = await Promise.all([
      this.routeStats(new Date(now.getTime() - DAY)),
      this.routeStats(new Date(now.getTime() - 15 * 60000)),
      this.prisma.platform.$queryRaw<
        { n: bigint }[]
      >`select coalesce(sum(errors), 0)::bigint as n from request_minutes where minute >= ${new Date(now.getTime() - HOUR)}`,
      this.prisma.platform.appError.count({ where: { status: "open", lastAt: { gte: new Date(now.getTime() - DAY) } } }),
      this.outside(),
      this.up(),
      this.prisma.platform.appError.findMany({
        where: { firstAt: { gte: new Date(now.getTime() - 7 * DAY) } },
        orderBy: { firstAt: "desc" },
        take: 20,
        select: { firstAt: true, message: true, where: true },
      }),
      this.prisma.platform.deliveryDay.findMany({ where: { day: today } }),
      (async () => {
        const f = this.file("restore-status.json");
        if (!f) return null;
        const r = await readStatus<RestoreStatus>(f);
        return r.state === "ok" ? r.value : null;
      })(),
      this.more
        .security(now)
        .then((v) => v.checks)
        .catch(() => []),
    ]);
    const dd = (c: string) => {
      const r = deliveryRows.find((x) => x.channel === c);
      return { sent: r?.sent ?? 0, failed: r?.failed ?? 0 };
    };
    const services = servicesFrom(status, events, logs, now);
    const recent = history.filter((h) => Date.parse(h.t) >= now.getTime() - 15 * 60000 && h.cpu !== null);
    const cpu15 = recent.length ? recent.reduce((a, h) => a + (h.cpu ?? 0), 0) / recent.length : null;
    const lastDeploy = deploys.at(-1) ?? null;
    const checks = buildChecks({
      now,
      status,
      services,
      cpu15,
      backup,
      database,
      ownDomains,
      lastDeploy,
      speed: { requests: quarter.requests, slowMs: quarter.slowMs, typicalMs: quarter.typicalMs },
      errors: { lastHour: Number(lastHour[0]?.n ?? 0), open24h: openErrors },
      outsideAt: outside.lastAt,
      deliveries: { email: dd("email"), push: dd("push") },
      restore,
      security,
    });

    const week = now.getTime() - 7 * DAY;
    const timeline: DevEvent[] = [
      ...deploys
        .filter((d) => Date.parse(d.at) >= week)
        .map((d): DevEvent => ({
          at: d.at,
          kind: d.ok ? "deploy" : "deployFailed",
          level: d.ok ? "ok" : "warn",
          text: d.ok ? `Deployed ${d.commit}: ${d.title}` : `Deploy of ${d.commit} failed; the previous version kept running`,
        })),
      ...events
        .filter((e) => e.kind !== "replaced" && Date.parse(e.at) >= week)
        .map((e): DevEvent => ({
          at: e.at,
          kind: e.kind === "stopped" ? "stopped" : "restart",
          level: e.kind === "stopped" ? "bad" : "warn",
          text: `${infoOf(e.service).label} ${e.kind === "stopped" ? "stopped" : "restarted"}${e.why ? `: ${e.why}` : ""}`,
        })),
      ...warnings.map((w): DevEvent => ({
        at: w.at.toISOString(),
        kind: "warning",
        level: "warn",
        text: `${w.summary}: emailed to the platform admins`,
      })),
      ...newErrors.map((e): DevEvent => ({
        at: e.firstAt.toISOString(),
        kind: "error",
        level: "bad",
        text: `New error on ${e.where}: ${e.message.slice(0, 120)}`,
      })),
    ];
    if (backup?.at && Date.parse(backup.at) >= week)
      timeline.push({
        at: backup.at,
        kind: backup.ok ? "backup" : "backupFailed",
        level: backup.ok ? "ok" : "bad",
        text: backup.ok
          ? `Database backup made${backup.offsite === "ok" ? ", and copied off the server" : ""}`
          : `Backup failed: ${backup.message ?? "no reason given"}`,
      });
    timeline.sort((a, b) => b.at.localeCompare(a.at));

    // CPU and memory, the last 24 hours, every 15 minutes.
    const chart: DevOverview["chart"] = [];
    const day = history.filter((h) => Date.parse(h.t) >= now.getTime() - DAY);
    for (let k = 0; k < day.length; k += 15) {
      const slice = day.slice(k, k + 15);
      const avg = (f: (h: (typeof slice)[number]) => number | null) => {
        const v = slice.map(f).filter((x): x is number => x !== null);
        return v.length ? Math.round((v.reduce((a, x) => a + x, 0) / v.length) * 10) / 10 : null;
      };
      chart.push({ t: slice[0]!.t, cpu: avg((h) => h.cpu), mem: avg((h) => h.mem) });
    }

    const backupCheck = checks.find((c) => c.key === "backup");
    return {
      now: now.toISOString(),
      checkedAt: status?.at ?? null,
      stale: !status || (now.getTime() - Date.parse(status.at)) / 60000 > STALE_MINUTES,
      checks,
      tiles: {
        cpu: cpu15 ?? status?.cpu?.percent ?? null,
        load: status?.cpu?.load5 ?? null,
        cores: status?.host?.cores ?? null,
        memory: status?.memory ?? null,
        disk: status?.disk ?? null,
        backupAt: backup?.lastGoodAt ?? null,
        backupLevel: backupCheck?.level ?? "off",
        services: { running: services.filter((s) => s.state === "running").length, all: services.length },
        typicalMs: last24.typicalMs,
        slowMs: last24.slowMs,
        requests24h: last24.requests,
        errors24h: last24.errors,
        upPercent: up.percent,
        lastDown: up.lastDown,
      },
      host: status?.host
        ? { os: status.host.os ?? null, uptimeSec: status.host.uptimeSec ?? null, docker: status.host.docker ?? null }
        : null,
      deploys: deploys.slice(-5).reverse(),
      events: timeline.slice(0, 60),
      chart,
    };
  }

  async services(now = new Date()): Promise<DevServicesView> {
    const [status, events, logs] = await Promise.all([this.status(), this.jsonl<ServerEvent>("events.jsonl", 2000), this.logNames()]);
    const services = servicesFrom(status, events, logs, now);
    // A log of a service not in the status (yet): still readable.
    for (const name of logs)
      if (!services.some((s) => s.key === name)) {
        const info = infoOf(name);
        services.push({
          key: name,
          label: info.label,
          role: info.role,
          state: "unknown",
          level: "off",
          status: "Not checked",
          startedAt: null,
          restarts: 0,
          restarts24h: 0,
          lastRestart: null,
          cpu: null,
          memMb: null,
          memLimitMb: null,
          hasLog: true,
        });
      }
    return { checkedAt: status?.at ?? null, services, logs, logsOn: !!this.env.LIVE_LOGS_DIR };
  }

  async data(): Promise<DevDataView> {
    const [status, days, backup, database] = await Promise.all([
      this.status(),
      this.jsonl<{ day: string; usedGb: number; percent: number }>("disk-days.jsonl", 120),
      this.backup(),
      this.database(),
    ]);
    const disk = status?.disk ?? null;
    const f = fullIn(days, disk?.freeGb ?? null);
    const goodAge = backup?.lastGoodAt ? (Date.now() - Date.parse(backup.lastGoodAt)) / HOUR : Infinity;
    return {
      checkedAt: status?.at ?? null,
      disk,
      fullInDays: f.days,
      growthGbPerDay: f.perDay,
      space: status?.space?.parts ?? [],
      spaceAt: status?.space?.at ?? null,
      days: days.slice(-30),
      backup: {
        level: !backup
          ? "off"
          : goodAge > BACKUP_MAX_AGE_HOURS || backup.offsite === "failed"
            ? "bad"
            : !backup.ok || backup.offsite === "off" || backup.offsite === "pending"
              ? "warn"
              : "ok",
        lastGoodAt: backup?.lastGoodAt ?? null,
        lastTryAt: backup?.at ?? null,
        ok: backup?.ok ?? null,
        message: backup?.message ?? null,
        dump: backup?.dump ?? null,
        offsite: backup?.offsite ?? null,
        offsiteAt: backup ? offsiteGoodAt(backup) : null,
      },
      database,
    };
  }

  async speed(range: "24h" | "7d", status: "open" | "fixed" = "open", now = new Date()): Promise<DevSpeedView> {
    const span = range === "7d" ? 7 * DAY : DAY;
    const since = new Date(now.getTime() - span);
    const stepMs = range === "7d" ? 6 * HOUR : HOUR;
    const [stats, rows, errors, fixedCount, outside, up, deploys] = await Promise.all([
      this.routeStats(since),
      this.prisma.platform.$queryRaw<{ t: Date; i: bigint; n: bigint; c: bigint }[]>`
        select date_bin(${`${stepMs / 1000} seconds`}::interval, minute, timestamptz '2000-01-01') as t, u.i, sum(u.b)::bigint as n, 0::bigint as c
        from request_minutes, unnest(buckets) with ordinality as u(b, i)
        where minute >= ${since} and route <> ${OUTSIDE_ROUTE} and route not like ${`${PAGE_PREFIX}%`} group by 1, u.i order by 1`,
      this.prisma.platform.appError.findMany({ where: { status }, orderBy: { lastAt: "desc" }, take: 50 }),
      this.prisma.platform.appError.count({ where: { status: "fixed" } }),
      this.outside(),
      this.up(),
      this.jsonl<DevDeploy>("deploys.jsonl", 200),
    ]);
    const steps = new Map<number, number[]>();
    for (const r of rows) {
      const k = r.t.getTime();
      const b = steps.get(k) ?? new Array(REQUEST_STEPS_MS.length + 1).fill(0);
      b[Number(r.i) - 1] = Number(r.n);
      steps.set(k, b);
    }
    const chart: DevSpeedView["chart"] = [];
    const origin = Date.parse("2000-01-01T00:00:00Z");
    for (let t = origin + Math.floor((since.getTime() - origin) / stepMs) * stepMs; t <= now.getTime(); t += stepMs) {
      const b = steps.get(t);
      chart.push({
        t: new Date(t).toISOString(),
        count: b ? b.reduce((a, x) => a + x, 0) : 0,
        typicalMs: b ? quantileMs(b, 0.5) : null,
        slowMs: b ? quantileMs(b, 0.95) : null,
      });
    }
    const afterDeploy = (at: Date) => [...deploys].reverse().find((d) => d.ok && Date.parse(d.at) <= at.getTime())?.commit ?? null;
    return {
      range,
      requests: stats.requests,
      errors: stats.errors,
      typicalMs: stats.typicalMs,
      slowMs: stats.slowMs,
      upPercent: up.percent,
      chart,
      slowest: stats.routes
        .filter((r) => r.count >= 5)
        .map((r) => ({
          route: r.route,
          count: r.count,
          errors: r.errors,
          typicalMs: quantileMs(r.buckets, 0.5),
          slowMs: quantileMs(r.buckets, 0.95),
        }))
        .sort((a, b) => (b.slowMs ?? 0) - (a.slowMs ?? 0))
        .slice(0, 10),
      // How fast pages showed their main part in the browser: typical, and 3 in 4 within (the usual measure).
      pages: stats.pages
        .filter((p) => p.count >= 3)
        .map((p) => ({ page: p.route, count: p.count, typicalMs: quantileMs(p.buckets, 0.5), slowMs: quantileMs(p.buckets, 0.75) }))
        .sort((a, b) => (b.slowMs ?? 0) - (a.slowMs ?? 0))
        .slice(0, 10),
      errorsList: errors.map((e): DevError => ({
        id: e.id,
        source: e.source,
        name: e.name,
        message: e.message,
        where: e.where,
        stack: e.stack,
        count: e.count,
        companyName: e.companyName,
        userName: e.userName,
        path: e.path,
        firstAt: e.firstAt.toISOString(),
        lastAt: e.lastAt.toISOString(),
        status: e.status === "fixed" ? "fixed" : "open",
        afterDeploy: afterDeploy(e.firstAt),
      })),
      fixedCount,
      outside,
    };
  }

  /** Marks an error fixed (it opens again if it comes back), or open again. */
  async markError(id: string, status: "open" | "fixed") {
    await this.prisma.platform.appError.update({ where: { id }, data: { status, fixedAt: status === "fixed" ? new Date() : null } });
    return { ok: true };
  }

  async logs(service: string, after: number | null): Promise<DevLogs> {
    if (!/^[A-Za-z0-9_.-]{1,40}$/.test(service)) throw new BadRequestException("Unknown service");
    const dir = this.env.LIVE_LOGS_DIR;
    if (!dir) return { service, lines: [], next: 0, missing: true };
    return readLog(dir, service, after);
  }
}

/** Dev tools (platform admin): how the server and the app are doing. */
@ApiTags("platform")
@Controller("platform/dev-tools")
export class DevToolsController {
  constructor(
    private readonly dev: DevToolsService,
    private readonly more: DevToolsMoreService,
  ) {}

  @PlatformRoute()
  @Get("jobs")
  jobs() {
    return this.more.jobs();
  }

  @PlatformRoute()
  @Get("security")
  security() {
    return this.more.security();
  }

  @PlatformRoute()
  @Get("companies")
  companies() {
    return this.more.companies();
  }

  @PlatformRoute()
  @Get("overview")
  overview() {
    return this.dev.overview();
  }

  @PlatformRoute()
  @Get("services")
  services() {
    return this.dev.services();
  }

  @PlatformRoute()
  @Get("data")
  data() {
    return this.dev.data();
  }

  /** Speed and errors: the last 24 hours (or 7 days), the slowest routes, and the errors (open, or fixed). */
  @PlatformRoute()
  @Get("speed")
  speed(@Query("range") range?: string, @Query("errors") errors?: string) {
    return this.dev.speed(range === "7d" ? "7d" : "24h", errors === "fixed" ? "fixed" : "open");
  }

  @PlatformRoute()
  @Post("errors/:id/fixed")
  @HttpCode(200)
  fixed(@Param("id", ParseUUIDPipe) id: string) {
    return this.dev.markError(id, "fixed");
  }

  @PlatformRoute()
  @Post("errors/:id/open")
  @HttpCode(200)
  reopen(@Param("id", ParseUUIDPipe) id: string) {
    return this.dev.markError(id, "open");
  }

  /** A service's live log: the end of it, or (after=) what was written since. */
  @PlatformRoute()
  @Get("logs")
  logs(@Query("service") service: string, @Query("after") after?: string) {
    const n = after === undefined || after === "" ? null : Number(after);
    if (n !== null && (!Number.isInteger(n) || n < 0)) throw new BadRequestException("after must be a byte offset");
    return this.dev.logs(service ?? "", n);
  }
}
