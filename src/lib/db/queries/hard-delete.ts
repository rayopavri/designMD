/**
 * Permanent removal of DESIGN.md files (bundles), shared by admin delete, admin
 * bulk delete and account deletion. Everything pointing at the rows (votes,
 * favorites cascade, collection items, job/request/discovery references) is
 * cleared first, then the rows go, all in one transaction so a failure part
 * way leaves nothing half-deleted.
 *
 * Screenshots live in storage, outside the database: callers pass the
 * returned rows to deleteScreenshots() after the transaction commits.
 */
import { and, inArray, or, sql } from 'drizzle-orm';
import { db, type DB } from '@/lib/db/client';
import {
  bundleRequests,
  bundleVotes,
  bundles,
  collectionItems,
  discoveryCandidates,
  generationJobs,
} from '@/lib/db/schema';

type Executor = DB | Parameters<Parameters<DB['transaction']>[0]>[0];

export interface DeletedBundle {
  id: string;
  slug: string;
  previewImageUrl: string | null;
}

/** Ids of the given bundles that a queued or running job is working on. */
export async function bundlesWithLiveRun(ids: string[], ex: Executor = db): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await ex
    .select({ target: generationJobs.targetBundleId, result: generationJobs.resultBundleId })
    .from(generationJobs)
    .where(
      and(
        inArray(generationJobs.status, ['queued', 'running']),
        or(inArray(generationJobs.targetBundleId, ids), inArray(generationJobs.resultBundleId, ids)),
      ),
    );
  const wanted = new Set(ids);
  const live = new Set<string>();
  for (const r of rows) {
    if (r.target && wanted.has(r.target)) live.add(r.target);
    if (r.result && wanted.has(r.result)) live.add(r.result);
  }
  return live;
}

/** Deletes the bundles inside `tx` (no transaction of its own). */
export async function hardDeleteBundlesIn(tx: Executor, ids: string[]): Promise<DeletedBundle[]> {
  if (ids.length === 0) return [];
  const idList = sql`ARRAY[${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}]`;
  await tx.delete(bundleVotes).where(inArray(bundleVotes.bundleId, ids));
  await tx.delete(collectionItems).where(inArray(collectionItems.bundleId, ids));
  await tx
    .update(bundleRequests)
    .set({ completedBundleId: null })
    .where(inArray(bundleRequests.completedBundleId, ids));
  await tx
    .update(generationJobs)
    .set({
      existingBundleId: sql`CASE WHEN existing_bundle_id = ANY(${idList}) THEN NULL ELSE existing_bundle_id END`,
      targetBundleId: sql`CASE WHEN target_bundle_id = ANY(${idList}) THEN NULL ELSE target_bundle_id END`,
      resultBundleId: sql`CASE WHEN result_bundle_id = ANY(${idList}) THEN NULL ELSE result_bundle_id END`,
    })
    .where(
      or(
        inArray(generationJobs.existingBundleId, ids),
        inArray(generationJobs.targetBundleId, ids),
        inArray(generationJobs.resultBundleId, ids),
      ),
    );
  await tx
    .update(discoveryCandidates)
    .set({ promotedToBundleId: null })
    .where(inArray(discoveryCandidates.promotedToBundleId, ids));
  return tx
    .delete(bundles)
    .where(inArray(bundles.id, ids))
    .returning({ id: bundles.id, slug: bundles.slug, previewImageUrl: bundles.previewImageUrl });
}

/** Deletes the bundles in their own transaction. */
export async function hardDeleteBundles(ids: string[]): Promise<DeletedBundle[]> {
  return db.transaction((tx) => hardDeleteBundlesIn(tx, ids));
}
