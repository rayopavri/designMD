/**
 * "Is a run writing this design skill right now?" — one answer for every
 * caller (start a run, owner actions, editor publish, account list).
 *
 * A run is linked to a bundle either as the run that created it
 * (result_bundle_id, set as soon as the draft is inserted) or as a re-run of
 * it (target_bundle_id). A queued/running job silent for longer than
 * RUN_LEASE_MS is dead: the supervisor reaps it, and it must not block anyone.
 */
import { and, eq, gt, inArray, or, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { bundles, generationJobs } from '@/lib/db/schema';
import { RUN_LEASE_MS } from './run-timing';

export type ActiveRun = {
  id: string;
  status: 'queued' | 'running';
  currentStep: string | null;
  /** This run created the bundle (as opposed to re-running it). */
  isFirstRun: boolean;
};

export async function activeRunForBundle(bundleId: string): Promise<ActiveRun | null> {
  const [job] = await db
    .select({
      id: generationJobs.id,
      status: generationJobs.status,
      currentStep: generationJobs.currentStep,
      targetBundleId: generationJobs.targetBundleId,
    })
    .from(generationJobs)
    .where(
      and(
        or(eq(generationJobs.resultBundleId, bundleId), eq(generationJobs.targetBundleId, bundleId)),
        inArray(generationJobs.status, ['queued', 'running']),
        gt(generationJobs.updatedAt, new Date(Date.now() - RUN_LEASE_MS)),
      ),
    )
    .orderBy(sql`${generationJobs.createdAt} DESC`)
    .limit(1);
  if (!job) return null;
  return {
    id: job.id,
    status: job.status as ActiveRun['status'],
    currentStep: job.currentStep ?? null,
    isFirstRun: job.targetBundleId == null,
  };
}

/** SQL for the id of the live run writing `bundles.id`, for list queries. */
export const activeRunJobIdSql = sql<string | null>`(
  SELECT ${generationJobs.id} FROM ${generationJobs}
  WHERE (${generationJobs.targetBundleId} = ${bundles.id} OR ${generationJobs.resultBundleId} = ${bundles.id})
    AND ${generationJobs.status} IN ('queued', 'running')
    AND ${generationJobs.updatedAt} > now() - make_interval(secs => ${Math.round(RUN_LEASE_MS / 1000)})
  ORDER BY ${generationJobs.createdAt} DESC
  LIMIT 1
)`;
