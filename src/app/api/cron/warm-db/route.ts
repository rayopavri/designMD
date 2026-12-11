/**
 * Cron endpoint — two jobs per tick:
 *   1. SELECT 1 to keep Neon out of its 5-min idle autosuspend.
 *   2. Expire stuck SINGLE-GENERATE jobs (batchId IS NULL) that died without
 *      cleanup — either `running` past the budget (worker SIGKILL'd before its
 *      catch ran) or `queued` with a lost QStash dispatch. Terminal failures,
 *      no resume.
 *
 * Batch jobs (batchId NOT NULL) are deliberately untouched here: the
 * supervise-batches cron owns their full lifecycle — reapStale resumes stuck
 * running rows on a 7-min lease, dispatchReady fills slots from the queue.
 * Letting this 5-min sweep fail batch rows would race that resume logic and
 * destroy jobs that are merely waiting for a concurrency slot.
 *
 * Triggered by GitHub Actions (Vercel Hobby crons are once-per-day now).
 * Auth: requires `Authorization: Bearer <CRON_SECRET>`.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { and, eq, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { RUN_LEASE_MS } from '@/lib/generator/run-timing';
import { db } from '@/lib/db/client';
import { generationJobs } from '@/lib/db/schema';
import { isCronAuthorized } from '@/lib/security/cron-auth';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';
import { checkDailyVolume, checkGenerationFailures } from '@/lib/generator/failure-alert';
import { isPruneTick, pruneOldJobs } from '@/lib/generator/job-retention';

export const runtime = 'nodejs';
// Room for the two alert checks (each may send an email) after the cleanup.
export const maxDuration = 30;

// Workers now have in-process timeouts (90s on Gemini, 150s on the design.md
// author, 70s on Anthropic) that throw inside the try/catch so failJob runs
// and the row flips to `failed` within seconds. The watchdog is the
// last-resort fallback for the case where the worker dies before its catch
// runs (platform termination, OOM, etc.). The 300s scrape/author budgets are
// last-resort caps; healthy workers advance updatedAt between provider
// substages, each of which is bounded at 150s or less. Five minutes without
// progress therefore indicates a stale single-generation job.
// Same lease as the batch supervisor (run-timing.ts).
const STUCK_JOB_AGE_MS = RUN_LEASE_MS;

export async function GET(req: NextRequest) {
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const cronSecret = process.env.CRON_SECRET;

  // env.ts rejects this at production startup. Keep the request-time guard so
  // this endpoint still fails closed if an alternate runtime bypasses that validation.
  if (nodeEnv === 'production' && (!cronSecret || cronSecret.length < 16)) {
    return NextResponse.json({ error: 'Cron configuration unavailable' }, { status: 503 });
  }

  if (
    !isCronAuthorized(req, {
      cronSecret,
      allowInternalDevFallback: false,
      nodeEnv,
    })
  ) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const startedAt = Date.now();
  try {
    // 1. Warm Neon.
    const [row] = (await db.execute(sql`SELECT 1 AS ping`)) as Array<{ ping: number }>;

    // 2. Expire stuck SINGLE-GENERATE jobs (batchId IS NULL). Two cases:
    //
    //    a) 'running' past STUCK_JOB_AGE_MS — a /generate worker died
    //       mid-pipeline (Vercel SIGKILL on maxDuration, OOM, etc.) so failJob
    //       never ran.
    //    b) 'queued' past STUCK_JOB_AGE_MS — a /generate job whose QStash
    //       dispatch was lost.
    //
    // Batch rows (batchId NOT NULL) are excluded in BOTH states — see the file
    // header. supervise-batches reaps/resumes running batch rows and dispatches
    // queued ones; touching them here would race that logic.
    const cutoff = new Date(Date.now() - STUCK_JOB_AGE_MS);
    const expired = await db
      .update(generationJobs)
      .set({
        status: 'failed',
        errorStep: 'watchdog',
        errorMessage: `Worker exceeded ${Math.round(STUCK_JOB_AGE_MS / 60_000)}min budget without status update`,
        phasePayload: null,
        imageData: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          lt(generationJobs.updatedAt, cutoff),
          isNull(generationJobs.batchId),
          or(eq(generationJobs.status, 'running'), eq(generationJobs.status, 'queued')),
        ),
      )
      .returning({ id: generationJobs.id });

    // 3. Delete uploaded screenshots from runs that have ended, whatever
    //    path ended them (worker failure, watchdog, admin cancel). They are
    //    only needed while a run is going.
    const purged = await db
      .update(generationJobs)
      .set({ imageData: null })
      .where(
        and(
          isNotNull(generationJobs.imageData),
          inArray(generationJobs.status, ['completed', 'failed']),
        ),
      )
      .returning({ id: generationJobs.id });

    // 4. Email an alert if generations are failing on our side (at most hourly).
    const alerted = await checkGenerationFailures();
    // 5. Warn when today's runs near the site-wide daily cap (at most daily).
    const volumeAlerted = await checkDailyVolume();
    // 6. Delete finished job rows past the retention window (hourly, batched).
    const now = new Date();
    const prunedJobs = isPruneTick(now)
      ? await pruneOldJobs(now).catch((err) => {
          console.error('[cron:warm-db] job prune failed:', safeDiagnosticErrorDetail(err));
          return 0;
        })
      : 0;

    const elapsedMs = Date.now() - startedAt;
    return NextResponse.json({
      ok: true,
      ping: row?.ping ?? null,
      expiredJobs: expired.length,
      purgedScreenshots: purged.length,
      failureAlertSent: alerted,
      volumeAlertSent: volumeAlerted,
      prunedJobs,
      elapsedMs,
    });
  } catch (err) {
    console.error('[cron:warm-db] failed:', safeDiagnosticErrorDetail(err));
    return NextResponse.json({ ok: false, error: 'cron_warm_failed' }, { status: 500 });
  }
}
