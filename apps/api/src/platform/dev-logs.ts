import { open, stat } from "node:fs/promises";
import path from "node:path";
import type {
  DevLogLine,
  DevLogs,
} from "@kebo/shared";

export const TS = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z) ?/;

// eslint-disable-next-line no-control-regex
export const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

export const ERR = /\b(error|fatal|exception|panic|unhandled)\b|"level":\s*(50|60|"error"|"fatal")|exited with code [1-9]|out of memory/i;

export const WARN = /\bwarn(ing)?\b|"level":\s*(40|"warn")/i;

export function logLine(raw: string): DevLogLine {
  const clean = raw.replace(ANSI, "");
  const m = TS.exec(clean);
  const text = m ? clean.slice(m[0].length) : clean;
  return {
    at: m ? m[1]!.replace(/\.(\d{3})\d*Z$/, ".$1Z") : null,
    text,
    level: ERR.test(text) ? "error" : WARN.test(text) ? "warn" : null,
  };
}

/** The first read: the end of the file. Later reads: what was written since `after` (at most this much). */
export const FIRST_BYTES = 64 * 1024;

export const MAX_BYTES = 256 * 1024;

export async function readLog(dir: string, service: string, after: number | null): Promise<DevLogs> {
  const file = path.join(dir, `${service}.log`);
  let size: number;
  try {
    size = (await stat(file)).size;
  } catch {
    return { service, lines: [], next: 0, missing: true };
  }
  // Moved to .log.1 since (over 5 MB): start again from the new file's end.
  let start = after !== null && after <= size ? after : Math.max(0, size - FIRST_BYTES);
  if (size - start > MAX_BYTES) start = size - MAX_BYTES;
  if (start === size) return { service, lines: [], next: size, missing: false };
  const fh = await open(file, "r");
  try {
    const buf = Buffer.alloc(size - start);
    await fh.read(buf, 0, buf.length, start);
    let text = buf.toString("utf8");
    // Started in the middle of a line (the first read, or more than MAX_BYTES since): skip to the next.
    if (start > 0 && start !== after) text = text.slice(text.indexOf("\n") + 1);
    // Keep a line still being written for the next read.
    const cut = text.lastIndexOf("\n");
    const whole = cut >= 0 ? text.slice(0, cut) : "";
    const next = size - Buffer.byteLength(text.slice(cut + 1), "utf8");
    return { service, lines: whole ? whole.split("\n").map(logLine) : [], next, missing: false };
  } finally {
    await fh.close();
  }
}

/* ---------------------------------------------------------------- the service */
