/**
 * Admin dashboard health panels: generation success/failure for a date
 * range, and active signed-in users. Editor-only — callers must check
 * `isEditor` first.
 */
import 'server-only';
import { and, count, desc, eq, gte, isNull, lt, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { generationJobs, users } from '@/lib/db/schema';
import type { DateRange } from '@/lib/admin/date-range';

export interface GenerationHealth {
  started: number;
  completed: number;
  failed: number;
  inProgress: number;
  /** completed / (completed + failed), 0–100; null when none finished. */
  successRate: number | null;
  /** Who started them. Admin = bulk uploads and editor re-runs. */
  bySource: { signedIn: number; signedOut: number; admin: number };
  /** Seconds from submission until the DESIGN.md was written. */
  medianSeconds: number | null;
  p90Seconds: number | null;
  topFailures: Array<{ step: string; message: string; count: number; lastAt: string }>;
}

export interface ActiveUsers {
  last24h: number;
  last7d: number;
  last30d: number;
  total: number;
}

const ADMIN_JOB = sql`(${generationJobs.batchId} IS NOT NULL OR ${generationJobs.targetBundleId} IS NOT NULL)`;
const FAILURE_MESSAGE_CHARS = 160;

function jobsInRange(range: DateRange) {
  return and(
    range.start ? gte(generationJobs.createdAt, range.start) : undefined,
    range.end ? lt(generationJobs.createdAt, range.end) : undefined,
  );
}

const n = (v: unknown) => Number(v ?? 0);
const secondsOrNull = (v: unknown) => (v === null || v === undefined ? null : Math.round(Number(v)));

export async function getGenerationHealth(range: DateRange): Promise<GenerationHealth> {
  const where = jobsInRange(range);
  const [[summary], failures] = await Promise.all([
    db
      .select({
        started: count(),
        completed: sql`count(*) filter (where ${generationJobs.status} = 'completed')`,
        failed: sql`count(*) filter (where ${generationJobs.status} = 'failed')`,
        inProgress: sql`count(*) filter (where ${generationJobs.status} in ('queued', 'running'))`,
        admin: sql`count(*) filter (where ${ADMIN_JOB})`,
        signedIn: sql`count(*) filter (where not ${ADMIN_JOB} and ${generationJobs.userId} is not null)`,
        signedOut: sql`count(*) filter (where not ${ADMIN_JOB} and ${generationJobs.userId} is null)`,
        medianSeconds: sql`percentile_cont(0.5) within group (order by extract(epoch from ${generationJobs.designMdDoneAt} - ${generationJobs.createdAt})) filter (where ${generationJobs.designMdDoneAt} is not null)`,
        p90Seconds: sql`percentile_cont(0.9) within group (order by extract(epoch from ${generationJobs.designMdDoneAt} - ${generationJobs.createdAt})) filter (where ${generationJobs.designMdDoneAt} is not null)`,
      })
      .from(generationJobs)
      .where(where),
    db
      .select({
        step: sql<string>`coalesce(${generationJobs.errorStep}, 'unknown')`,
        message: sql<string>`left(coalesce(${generationJobs.errorMessage}, 'No message recorded'), ${FAILURE_MESSAGE_CHARS})`,
        count: count(),
        lastAt: sql<Date>`max(${generationJobs.updatedAt})`,
      })
      .from(generationJobs)
      .where(and(where, eq(generationJobs.status, 'failed')))
      .groupBy(sql`1`, sql`2`)
      .orderBy(desc(count()))
      .limit(5),
  ]);

  const completed = n(summary?.completed);
  const failed = n(summary?.failed);
  const finished = completed + failed;
  return {
    started: n(summary?.started),
    completed,
    failed,
    inProgress: n(summary?.inProgress),
    successRate: finished > 0 ? Math.round((completed / finished) * 1000) / 10 : null,
    bySource: { signedIn: n(summary?.signedIn), signedOut: n(summary?.signedOut), admin: n(summary?.admin) },
    medianSeconds: secondsOrNull(summary?.medianSeconds),
    p90Seconds: secondsOrNull(summary?.p90Seconds),
    topFailures: failures.map((f) => ({
      step: f.step,
      message: f.message,
      count: n(f.count),
      lastAt: new Date(f.lastAt).toISOString(),
    })),
  };
}

/**
 * Signed-in people seen recently, from users.last_seen_at (refreshed at
 * sign-in and, at most hourly, when the site loads their session).
 * Always relative to now, not to the dashboard's date range.
 */
export async function getActiveUsers(): Promise<ActiveUsers> {
  const [row] = await db
    .select({
      total: count(),
      last24h: sql`count(*) filter (where ${users.lastSeenAt} > now() - interval '24 hours')`,
      last7d: sql`count(*) filter (where ${users.lastSeenAt} > now() - interval '7 days')`,
      last30d: sql`count(*) filter (where ${users.lastSeenAt} > now() - interval '30 days')`,
    })
    .from(users)
    .where(isNull(users.deletedAt));
  return { total: n(row?.total), last24h: n(row?.last24h), last7d: n(row?.last7d), last30d: n(row?.last30d) };
}
