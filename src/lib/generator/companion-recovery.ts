/**
 * Re-sends companion-prompt work whose queue message was lost.
 *
 * The companion worker is queued once, best-effort. If that message never
 * arrives (or the worker died before finishing), the bundle would say
 * "pending" forever. The supervisor calls this every minute: a finished run
 * whose companion hasn't started (or started and went silent) past the run
 * lease is queued again, at most a few times, and only within the first hour.
 */
import { sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { enqueueTask } from '@/lib/queue';
import { RUN_LEASE_MS } from '@/lib/generator/run-timing';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';

// attempts starts at 1 and the supervisor's reaper may have used one more.
const MAX_ATTEMPTS = 4;

export async function recoverLostCompanions(): Promise<number> {
  const leaseSeconds = Math.round(RUN_LEASE_MS / 1000);
  // Claim the rows (bumping attempts + updated_at) before queueing, so two
  // supervisor ticks never queue the same companion twice.
  const claimed = (await db.execute(sql`
    UPDATE generation_jobs j
    SET attempts = j.attempts + 1, updated_at = now()
    FROM bundles b
    WHERE b.id = j.result_bundle_id
      AND j.status = 'completed'
      AND j.companion_done_at IS NULL
      AND j.phase_payload IS NOT NULL
      AND j.attempts < ${MAX_ATTEMPTS}
      AND j.updated_at < now() - make_interval(secs => ${leaseSeconds})
      AND j.updated_at > now() - interval '1 hour'
      AND (j.companion_started_at IS NULL
           OR j.companion_started_at < now() - make_interval(secs => ${leaseSeconds}))
      AND b.companion_status = 'pending'
      AND b.design_md IS NOT NULL
      AND b.status <> 'archived'
    RETURNING j.id
  `)) as unknown as Array<{ id: string }>;

  let queued = 0;
  for (const row of claimed) {
    try {
      await enqueueTask('generate-companion', { jobId: row.id });
      queued++;
    } catch (err) {
      console.error(`[companion-recovery] re-queue failed for job ${row.id}:`, safeDiagnosticErrorDetail(err));
    }
  }
  return queued;
}
