/**
 * Bulk-upload supervisor cron.
 *
 * Triggered every 5 minutes by the supervise-batches GitHub Actions workflow
 * as an independent backstop; the vercel.json entry runs every minute on the
 * current Pro deployment. It reconciles
 * batch state from the DB, which is the single source of truth:
 *   1. reapStale()     — resume or fail jobs that stopped making progress.
 *   2. dispatchReady() — start queued jobs up to the global concurrency cap.
 *   3. archiveEmptyDraftsOfFailedRuns() — drafts left empty by dead runs.
 *   4. recoverLostCompanions() — re-send companion work whose message was lost.
 *
 * This is the backstop that makes the pipeline self-healing: any job orphaned
 * by a dropped queue message or a killed function is picked back up here,
 * without depending on workers chaining to one another. The happy path still
 * dispatches inline (each worker refills a slot on completion), so a 5-min
 * cadence is enough — it only has to catch what slipped through.
 *
 * Auth: requires `Authorization: Bearer <CRON_SECRET>` in production. In local
 * development, the internal task token may trigger the supervisor by hand.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { env } from '@/lib/env';
import { dispatchReady, reapStale } from '@/lib/generator/batch';
import { archiveEmptyDraftsOfFailedRuns } from '@/lib/generator/empty-drafts';
import { recoverLostCompanions } from '@/lib/generator/companion-recovery';
import { isCronAuthorized } from '@/lib/security/cron-auth';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';

// Enqueues + DB writes only — no pipeline work runs here, so it stays well
// under the timeout. Node runtime for Postgres access.
export const runtime = 'nodejs';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  if (
    !isCronAuthorized(req, {
      cronSecret: env.CRON_SECRET,
      internalTaskToken: env.INTERNAL_TASK_TOKEN,
      allowInternalDevFallback: true,
      nodeEnv: env.NODE_ENV,
    })
  ) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    // Reap first so freed slots are available to the dispatcher in the same tick.
    const reaped = await reapStale();
    const dispatched = await dispatchReady();
    // Then tidy up drafts left empty by runs that died (any path).
    const emptyDraftsArchived = await archiveEmptyDraftsOfFailedRuns().catch((err) => {
      console.error('[cron:supervise-batches] empty-draft sweep failed:', safeDiagnosticErrorDetail(err));
      return 0;
    });
    // And re-send companion prompts whose queue message was lost.
    const companionsRequeued = await recoverLostCompanions().catch((err) => {
      console.error('[cron:supervise-batches] companion recovery failed:', safeDiagnosticErrorDetail(err));
      return 0;
    });
    return NextResponse.json({ ok: true, reaped, dispatched, emptyDraftsArchived, companionsRequeued });
  } catch (err) {
    console.error('[cron:supervise-batches] failed:', safeDiagnosticErrorDetail(err));
    return NextResponse.json({ error: 'cron_supervision_failed' }, { status: 500 });
  }
}
