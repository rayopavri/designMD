/**
 * Retention for generation_jobs rows. A run's row is needed while it runs, for
 * the per-website and hourly limits (days, not months), and briefly for
 * support. After JOB_RETENTION_DAYS a finished row is deleted; the design
 * skill it made lives on in `bundles`. Nothing references job rows.
 */
import { and, inArray, lt, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { generationJobs } from '@/lib/db/schema';

export const JOB_RETENTION_DAYS = 90;
/** Rows deleted per pass, so one pass stays quick. */
const PRUNE_BATCH = 500;

/** warm-db runs every 5 minutes; prune in the first tick of each hour. */
export function isPruneTick(now: Date): boolean {
  return now.getUTCMinutes() < 5;
}

export function pruneCutoff(now: Date): Date {
  return new Date(now.getTime() - JOB_RETENTION_DAYS * 24 * 60 * 60 * 1000);
}

/** Deletes up to PRUNE_BATCH finished jobs older than the cutoff. */
export async function pruneOldJobs(now = new Date()): Promise<number> {
  const old = db
    .select({ id: generationJobs.id })
    .from(generationJobs)
    .where(
      and(
        inArray(generationJobs.status, ['completed', 'failed']),
        lt(generationJobs.updatedAt, pruneCutoff(now)),
      ),
    )
    .limit(PRUNE_BATCH);
  const deleted = await db
    .delete(generationJobs)
    .where(sql`${generationJobs.id} IN (${old})`)
    .returning({ id: generationJobs.id });
  return deleted.length;
}
