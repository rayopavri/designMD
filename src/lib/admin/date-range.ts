/**
 * Date range for the admin dashboard, carried in the URL as ?from=YYYY-MM-DD
 * &to=YYYY-MM-DD (UTC days, both inclusive). Either end may be missing.
 */
export interface DateRange {
  /** Inclusive start of the first day, or null for no lower bound. */
  start: Date | null;
  /** Exclusive end: the start of the day after `to`, or null. */
  end: Date | null;
  /** The validated params, echoed back to the UI. */
  from: string | null;
  to: string | null;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

function parseDay(value: string | string[] | undefined): Date | null {
  if (typeof value !== "string" || !DAY_RE.test(value)) return null;
  const d = new Date(`${value}T00:00:00.000Z`);
  // Rejects impossible dates such as 2026-02-31, which Date would roll over.
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value ? null : d;
}

export function parseDateRange(
  from: string | string[] | undefined,
  to: string | string[] | undefined,
): DateRange {
  let start = parseDay(from);
  let last = parseDay(to);
  if (start && last && start > last) [start, last] = [last, start];
  return {
    start,
    end: last ? new Date(last.getTime() + DAY_MS) : null,
    from: start ? start.toISOString().slice(0, 10) : null,
    to: last ? last.toISOString().slice(0, 10) : null,
  };
}

export const isWithin = (date: Date, range: DateRange) =>
  (!range.start || date >= range.start) && (!range.end || date < range.end);

/** The from/to for "the last N days, today included" in UTC. */
export function lastDays(days: number, today = new Date()): { from: string; to: string } {
  const to = today.toISOString().slice(0, 10);
  const from = new Date(Date.parse(`${to}T00:00:00.000Z`) - (days - 1) * DAY_MS).toISOString().slice(0, 10);
  return { from, to };
}

/** Longest daily chart; longer periods are shown week by week. */
const MAX_DAILY_POINTS = 92;
/** All time: chart the last 90 days. */
const DEFAULT_TREND_DAYS = 90;

/**
 * The buckets the trend chart covers: the selected period (an open end is
 * clipped to today, an open start to 90 days back), by day, or by week
 * (weeks start Monday, as Postgres date_trunc does) when that is long.
 */
export function trendWindow(
  range: Pick<DateRange, "start" | "end">,
  now = new Date(),
): { start: Date; end: Date; bucket: "day" | "week"; days: string[] } {
  const todayStart = Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`);
  const end = range.end ? Math.min(range.end.getTime(), todayStart + DAY_MS) : todayStart + DAY_MS;
  const start = range.start ? range.start.getTime() : end - DEFAULT_TREND_DAYS * DAY_MS;
  const bucket = (end - start) / DAY_MS > MAX_DAILY_POINTS ? "week" : "day";

  // Weeks start on Monday, matching Postgres date_trunc('week').
  const first = bucket === "week" ? start - ((new Date(start).getUTCDay() + 6) % 7) * DAY_MS : start;
  const step = bucket === "week" ? 7 * DAY_MS : DAY_MS;
  const days: string[] = [];
  for (let t = first; t < end; t += step) days.push(new Date(t).toISOString().slice(0, 10));
  return { start: new Date(first), end: new Date(Math.max(end, first)), bucket, days };
}
