import { readFile } from "node:fs/promises";
import type {
  DevLevel,
  DevService,
} from "@kebo/shared";

/** server.json, written every minute by deploy/server/kebo-status.py. */
export interface ServerStatus {
  at: string;
  host?: { os?: string; uptimeSec?: number | null; docker?: string | null; cores?: number | null };
  cpu?: { percent: number | null; load1?: number; load5?: number; load15?: number };
  memory?: { totalMb: number; usedMb: number; percent: number } | null;
  disk?: { totalGb: number; usedGb: number; freeGb: number; percent: number };
  services?: {
    name: string;
    id: string;
    state: string;
    health?: string | null;
    startedAt?: string | null;
    restarts?: number;
    oomKilled?: boolean;
    exitCode?: number | null;
    cpu?: number | null;
    memMb?: number | null;
    memLimitMb?: number | null;
  }[];
  /** The API answered the server's own check this minute. */
  api?: { ok: boolean; ms: number } | null;
  ports?: number[];
  firewall?: "on" | "off" | null;
  sshPassword?: boolean | null;
  updates?: { all: number; security: number; reboot: boolean | null } | null;
  space?: { at: string; parts: { key: string; label: string; gb: number }[] } | null;
  certificates?: { host: string; ok: boolean; endsAt?: string; error?: string }[] | null;
}

export interface ServerEvent {
  at: string;
  service: string;
  kind: "restarted" | "replaced" | "stopped";
  why?: string;
}

/** Each container in plain words. */
export const SERVICE_INFO: Record<string, { label: string; role: string; order: number }> = {
  web: { label: "Web", role: "the pages people open", order: 1 },
  api: { label: "API", role: "does the work behind every page", order: 2 },
  worker: { label: "Worker", role: "reminders, emails and checks", order: 3 },
  db: { label: "Database", role: "all the companies' records", order: 4 },
  minio: { label: "Files", role: "uploaded files and PDFs", order: 5 },
  backup: { label: "Backup", role: "copies the database every night", order: 6 },
  proxy: { label: "Address server", role: "addresses and certificates (Caddy)", order: 7 },
};

export const infoOf = (name: string) => SERVICE_INFO[name] ?? { label: name, role: "", order: 99 };

/** The status is late after this long (the timer writes it every minute). */
export const STALE_MINUTES = 5;

export const HOUR = 3_600_000;

export const DAY = 24 * HOUR;

export const pct = (n: number) => `${Math.round(n)}%`;

export const gb = (n: number) => `${n >= 10 ? Math.round(n) : Math.round(n * 10) / 10} GB`;

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const dayText = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });

export async function readJsonl<T>(file: string, last = 5000): Promise<T[]> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return [];
  }
  const out: T[] = [];
  for (const line of text.split("\n").slice(-last)) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as T);
    } catch {
      // a half-written line: skipped
    }
  }
  return out;
}

/* ---------------------------------------------------------------- the services */

export function servicesFrom(status: ServerStatus | null, events: ServerEvent[], logs: string[], now: Date): DevService[] {
  const since = now.getTime() - DAY;
  return (status?.services ?? [])
    .map((s) => {
      const info = infoOf(s.name);
      const restarts = events.filter((e) => e.service === s.name && e.kind === "restarted");
      const recent = restarts.filter((e) => Date.parse(e.at) >= since);
      const last = restarts.at(-1);
      const running = s.state === "running";
      const memPct = s.memMb && s.memLimitMb ? (100 * s.memMb) / s.memLimitMb : null;
      let level: DevLevel = "ok";
      let text = "Running";
      if (!running) [level, text] = ["bad", s.state === "restarting" ? "Restarting" : "Stopped"];
      else if (s.health === "unhealthy") [level, text] = ["bad", "Not answering"];
      else if (s.health === "starting") [level, text] = ["warn", "Starting"];
      else if (recent.length) [level, text] = ["warn", `Restarted ${plural(recent.length, "time")} today`];
      else if (memPct !== null && memPct >= 90) [level, text] = ["warn", "Memory almost full"];
      return {
        key: s.name,
        label: info.label,
        role: info.role,
        state: s.state,
        level,
        status: text,
        startedAt: s.startedAt ?? null,
        restarts: s.restarts ?? 0,
        restarts24h: recent.length,
        lastRestart: last ? { at: last.at, why: last.why ?? "restarted" } : null,
        cpu: s.cpu ?? null,
        memMb: s.memMb ?? null,
        memLimitMb: s.memLimitMb ?? null,
        hasLog: logs.includes(s.name),
        order: info.order,
      };
    })
    .sort((a, b) => a.order - b.order)
    .map(({ order: _o, ...s }) => s);
}

/* ---------------------------------------------------------------- the checks (the map) */

export const msText = (ms: number) => (ms >= 1000 ? `${Math.round(ms / 100) / 10} s` : `${ms} ms`);

export function upFor(startedAt: string | null, now: Date) {
  if (!startedAt) return "—";
  const s = (now.getTime() - Date.parse(startedAt)) / 1000;
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min`;
  if (s < 48 * 3600) return `${Math.round(s / 3600)} hours`;
  return `${Math.round(s / 86400)} days`;
}

export function agoShort(iso: string, now: Date) {
  const h = (now.getTime() - Date.parse(iso)) / HOUR;
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min ago`;
  if (h < 48) return `${Math.round(h)} hour${Math.round(h) === 1 ? "" : "s"} ago`;
  return `${Math.round(h / 24)} days ago`;
}

/** When the disk is full at the growth of the last 14 days (null: not growing). */
export function fullIn(days: { day: string; usedGb: number }[], freeGb: number | null): { days: number | null; perDay: number | null } {
  const last = days.slice(-15);
  if (last.length < 3 || freeGb === null) return { days: null, perDay: null };
  const first = last[0]!;
  const end = last.at(-1)!;
  const span = (Date.parse(end.day) - Date.parse(first.day)) / DAY;
  const perDay = span > 0 ? (end.usedGb - first.usedGb) / span : 0;
  if (perDay <= 0.05) return { days: null, perDay: Math.round(perDay * 100) / 100 };
  return { days: Math.max(0, Math.floor(freeGb / perDay)), perDay: Math.round(perDay * 100) / 100 };
}

/* ---------------------------------------------------------------- live logs */
