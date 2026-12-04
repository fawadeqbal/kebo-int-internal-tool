import { todayIn } from "@kebo/utils";

/**
 * Dates for tests, counted from today where the company is. A test must not
 * carry a calendar date that the real calendar will pass: it fails on that day.
 */
const TZ = process.env.APP_TIME_ZONE ?? "Asia/Shanghai";
export const today = todayIn(TZ);

/**
 * Today where the company is, worked out now. `today` is worked out once, as the file loads: a run that crosses
 * the company's midnight (16:00 UTC for Shanghai) then sends yesterday's date beside a day the API wrote today, so
 * a test that answers a record the API dated (a bill paid on the day) asks for this instead.
 */
export const todayNow = () => todayIn(TZ);

/** The day n days from today (negative: before today), as YYYY-MM-DD. */
export const day = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * A call the API dates by itself (a day it writes, or counts from), with the days it can have used: today where
 * the company is just before and just after the call. One day, or two when its midnight fell in between; a test
 * checks the API's day is one of them, and counts from that day.
 */
export async function dated<T>(call: () => Promise<T>): Promise<{ r: T; days: string[] }> {
  const before = todayNow();
  const r = await call();
  const after = todayNow();
  return { r, days: before === after ? [before] : [before, after] };
}
