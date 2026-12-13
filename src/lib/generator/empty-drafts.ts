/**
 * Clean-up for drafts a run created but never filled.
 *
 * A fresh run creates its private draft before the DESIGN.md is written. If
 * the run then dies (worker failure, watchdog, supervisor reap, a lost queue
 * message), the empty draft would block "try again" for that address and say
 * "still being written" when it isn't. The worker's own failure path archives
 * it; this sweep covers every other way a run can end.
 */
import { sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';

/** Archives empty private drafts whose run has failed and that no run is still writing. */
export async function archiveEmptyDraftsOfFailedRuns(): Promise<number> {
  const result = await db.execute(sql`
    UPDATE bundles b
    SET status = 'archived', updated_at = now()
    WHERE b.status = 'personal'
      AND b.design_md IS NULL
      AND EXISTS (
        SELECT 1 FROM generation_jobs j
        WHERE j.result_bundle_id = b.id AND j.status = 'failed'
      )
      AND NOT EXISTS (
        SELECT 1 FROM generation_jobs j
        WHERE (j.result_bundle_id = b.id OR j.target_bundle_id = b.id)
          AND j.status IN ('queued', 'running')
      )
    RETURNING b.id
  `);
  return result.rowCount ?? result.rows.length;
}
