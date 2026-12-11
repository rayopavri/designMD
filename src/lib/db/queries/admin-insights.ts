/**
 * Admin dashboard insight panels: sign-up conversion, quality and review,
 * daily trends, and generation refusals. Editor-only — callers must check
 * `isEditor` first.
 */
import 'server-only';
import { and, count, gte, isNull, lt, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { abuseSignals, bundleEvents, bundles, generationJobs, users } from '@/lib/db/schema';
import { trendWindow, type DateRange } from '@/lib/admin/date-range';
import { isMissingTable } from '@/lib/db/queries/bundle-events';

const n = (v: unknown) => Number(v ?? 0);

function inRange(column: AnyColumn, range: Pick<DateRange, 'start' | 'end'>): SQL | undefined {
  return and(range.start ? gte(column, range.start) : undefined, range.end ? lt(column, range.end) : undefined);
}

const NOT_ADMIN_JOB = sql`(${generationJobs.batchId} IS NULL AND ${generationJobs.targetBundleId} IS NULL)`;

// ── Sign-up conversion ─────────────────────────────────────────────────────

export interface Conversion {
  /** Finished designs made while signed out, in the period. */
  signedOutDesigns: number;
  /** Of those, how many were claimed by an account (the visitor signed up or in). */
  claimedDesigns: number;
  /** Accounts that claimed at least one of them. */
  claimingAccounts: number;
  /** claimed / signed-out designs, 0–100; null when there were none. */
  rate: number | null;
}

export async function getConversion(range: DateRange): Promise<Conversion> {
  const [row] = await db
    .select({
      total: count(),
      claimed: sql`count(*) filter (where ${bundles.createdBy} is not null)`,
      accounts: sql`count(distinct ${bundles.createdBy})`,
    })
    .from(generationJobs)
    .innerJoin(bundles, sql`${bundles.id} = ${generationJobs.resultBundleId}`)
    .where(
      and(
        isNull(generationJobs.userId),
        NOT_ADMIN_JOB,
        sql`${generationJobs.status} = 'completed'`,
        inRange(generationJobs.createdAt, range),
      ),
    );
  const total = n(row?.total);
  const claimed = n(row?.claimed);
  return {
    signedOutDesigns: total,
    claimedDesigns: claimed,
    claimingAccounts: n(row?.accounts),
    rate: total > 0 ? Math.round((claimed / total) * 1000) / 10 : null,
  };
}

// ── Quality and review ─────────────────────────────────────────────────────

export interface QualityReview {
  /** Designs created in the period, by status. */
  byStatus: Record<string, number>;
  /** Mean quality score (0–100) of designs created in the period. */
  averageScore: number | null;
  /** Share scoring 70+ (the auto-publish bar), 0–100. */
  highScoreRate: number | null;
  /** Waiting for review right now, regardless of period. */
  queueSize: number;
  oldestWaitingSince: string | null;
}

export async function getQualityReview(range: DateRange): Promise<QualityReview> {
  const [statusRows, [scores], [queue]] = await Promise.all([
    db
      .select({ status: bundles.status, n: count() })
      .from(bundles)
      .where(inRange(bundles.createdAt, range))
      .groupBy(bundles.status),
    db
      .select({
        avg: sql`avg(${bundles.coverageScore})`,
        scored: count(bundles.coverageScore),
        high: sql`count(*) filter (where ${bundles.coverageScore} >= 70)`,
      })
      .from(bundles)
      .where(inRange(bundles.createdAt, range)),
    db
      .select({ n: count(), oldest: sql<Date | null>`min(coalesce(${bundles.submittedAt}, ${bundles.createdAt}))` })
      .from(bundles)
      .where(sql`${bundles.status} = 'pending_review'`),
  ]);
  const scored = n(scores?.scored);
  return {
    byStatus: Object.fromEntries(statusRows.map((r) => [r.status, n(r.n)])),
    averageScore: scored > 0 ? Math.round(n(scores?.avg)) : null,
    highScoreRate: scored > 0 ? Math.round((n(scores?.high) / scored) * 100) : null,
    queueSize: n(queue?.n),
    oldestWaitingSince: queue?.oldest ? new Date(queue.oldest).toISOString() : null,
  };
}

// ── Daily trends ───────────────────────────────────────────────────────────

export interface TrendPoint {
  /** Bucket start, YYYY-MM-DD (UTC). */
  day: string;
  signUps: number;
  generations: number;
  failed: number;
  downloads: number;
  copies: number;
}

export interface Trends {
  bucket: 'day' | 'week';
  points: TrendPoint[];
  /** False until the bundle_events migration has been applied. */
  eventsTracked: boolean;
}

type Bucketed = Array<{ day: string; n: number }>;

type BucketSource = typeof users | typeof generationJobs;

async function bucketed(
  from: BucketSource,
  column: AnyColumn,
  where: SQL | undefined,
  bucket: 'day' | 'week',
): Promise<Bucketed> {
  const day = sql<string>`to_char(date_trunc(${bucket}, ${column} at time zone 'UTC'), 'YYYY-MM-DD')`;
  const rows = await db.select({ day, n: count() }).from(from).where(where).groupBy(sql`1`);
  return rows.map((r) => ({ day: r.day, n: n(r.n) }));
}

export async function getTrends(range: DateRange, now = new Date()): Promise<Trends> {
  const window = trendWindow(range, now);
  const span = { start: window.start, end: window.end };
  const [signUps, generations, failed, events] = await Promise.all([
    bucketed(users, users.createdAt, and(isNull(users.deletedAt), inRange(users.createdAt, span)), window.bucket),
    bucketed(generationJobs, generationJobs.createdAt, inRange(generationJobs.createdAt, span), window.bucket),
    bucketed(
      generationJobs,
      generationJobs.createdAt,
      and(inRange(generationJobs.createdAt, span), sql`${generationJobs.status} = 'failed'`),
      window.bucket,
    ),
    (async () => {
      const day = sql<string>`to_char(date_trunc(${window.bucket}, ${bundleEvents.createdAt} at time zone 'UTC'), 'YYYY-MM-DD')`;
      try {
        const rows = await db
          .select({ day, kind: bundleEvents.kind, n: count() })
          .from(bundleEvents)
          .where(inRange(bundleEvents.createdAt, span))
          .groupBy(sql`1`, bundleEvents.kind);
        return { rows, tracked: true };
      } catch (err) {
        if (isMissingTable(err)) return { rows: [], tracked: false };
        throw err;
      }
    })(),
  ]);

  const byDay = (list: Bucketed) => new Map(list.map((r) => [r.day, r.n]));
  const su = byDay(signUps);
  const gen = byDay(generations);
  const fail = byDay(failed);
  const dl = new Map<string, number>();
  const cp = new Map<string, number>();
  for (const r of events.rows) {
    const target = r.kind === 'copy' ? cp : dl;
    target.set(r.day, (target.get(r.day) ?? 0) + n(r.n));
  }

  return {
    bucket: window.bucket,
    eventsTracked: events.tracked,
    points: window.days.map((day) => ({
      day,
      signUps: su.get(day) ?? 0,
      generations: gen.get(day) ?? 0,
      failed: fail.get(day) ?? 0,
      downloads: dl.get(day) ?? 0,
      copies: cp.get(day) ?? 0,
    })),
  };
}

// ── Refusals ───────────────────────────────────────────────────────────────

export interface Refusals {
  total: number;
  /** Signed-out visitors refused: free run used, or the per-network hourly cap. */
  signedOut: number;
  /** Signed-in users who hit their hourly limit. */
  signedIn: number;
  /** Refused because the site-wide daily cap was reached or generation was paused. */
  siteCap: number;
  /** Distinct signed-in accounts refused. */
  accounts: number;
}

export async function getRefusals(range: DateRange): Promise<Refusals> {
  const [row] = await db
    .select({
      total: count(),
      signedOut: sql`count(*) filter (where ${abuseSignals.signalType} = 'rate_limited' and ${abuseSignals.userId} is null)`,
      signedIn: sql`count(*) filter (where ${abuseSignals.signalType} = 'rate_limited' and ${abuseSignals.userId} is not null)`,
      siteCap: sql`count(*) filter (where ${abuseSignals.signalType} in ('daily_limit', 'paused'))`,
      accounts: sql`count(distinct ${abuseSignals.userId})`,
    })
    .from(abuseSignals)
    .where(
      and(
        sql`${abuseSignals.signalType} in ('rate_limited', 'daily_limit', 'paused')`,
        inRange(abuseSignals.createdAt, range),
      ),
    );
  return {
    total: n(row?.total),
    signedOut: n(row?.signedOut),
    signedIn: n(row?.signedIn),
    siteCap: n(row?.siteCap),
    accounts: n(row?.accounts),
  };
}

