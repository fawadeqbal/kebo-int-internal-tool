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
