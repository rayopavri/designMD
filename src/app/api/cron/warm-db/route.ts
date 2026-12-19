/**
 * Cron endpoint, every 5 minutes (Vercel cron; GitHub Actions as backup):
 *   1. SELECT 1 as a cheap database liveness check.
 *   2. Fail single-generate jobs still `queued` past the run lease: their
 *      QStash dispatch was lost, so no worker will ever pick them up.
 *   3. Drop uploaded screenshots from runs that have ended.
 *   4-6. Failure and volume alerts, and hourly pruning of old job rows.
 *   7. Hourly: archive anonymous drafts unclaimed after 30 days.
 *
 * `running` jobs are deliberately untouched here, single or batch: the
 * supervise-batches cron (every minute) owns them. Its reapStale resumes a
 * stalled run on the same lease and fails it only after repeated attempts, so
 * failing running rows here would race that and kill runs it could resume.
 * Queued batch rows are untouched too: they wait for a concurrency slot.
 *
 * Auth: requires `Authorization: Bearer <CRON_SECRET>`.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { and, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { RUN_LEASE_MS } from '@/lib/generator/run-timing';
import { db, rowsOf } from '@/lib/db/client';
import { generationJobs } from '@/lib/db/schema';
import { isCronAuthorized } from '@/lib/security/cron-auth';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';
import { checkDailyVolume, checkGenerationFailures } from '@/lib/generator/failure-alert';
import { isPruneTick, pruneOldJobs } from '@/lib/generator/job-retention';
import { archiveUnclaimedAnonDrafts } from '@/lib/generator/anon-draft-cleanup';
import { refreshAfterBundleChange } from '@/lib/generator/revalidate-bundle';

export const runtime = 'nodejs';
// Room for the two alert checks (each may send an email) after the cleanup.
export const maxDuration = 30;

// A queued run that hasn't started within the run lease was never dispatched.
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
    // 1. Database liveness check.
    const [row] = rowsOf<{ ping: number }>(await db.execute(sql`SELECT 1 AS ping`));

    // 2. Fail single-generate jobs still queued past the lease (lost dispatch).
    //    Running jobs belong to supervise-batches; queued batch rows wait for
    //    a slot. See the file header.
    const cutoff = new Date(Date.now() - STUCK_JOB_AGE_MS);
    const expired = await db
      .update(generationJobs)
      .set({
        status: 'failed',
        errorStep: 'watchdog',
        errorMessage: `Run never started within ${Math.round(STUCK_JOB_AGE_MS / 60_000)}min (dispatch lost)`,
        phasePayload: null,
        imageData: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          lt(generationJobs.updatedAt, cutoff),
          isNull(generationJobs.batchId),
          eq(generationJobs.status, 'queued'),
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
    // 7. Archive anonymous drafts nobody claimed within 30 days (hourly, batched).
    const archivedAnonDrafts = isPruneTick(now)
      ? await archiveUnclaimedAnonDrafts(now).catch((err) => {
          console.error('[cron:warm-db] anonymous draft cleanup failed:', safeDiagnosticErrorDetail(err));
          return [] as string[];
        })
      : [];
    if (archivedAnonDrafts.length > 0) refreshAfterBundleChange(archivedAnonDrafts);

    const elapsedMs = Date.now() - startedAt;
    return NextResponse.json({
      ok: true,
      ping: row?.ping ?? null,
      expiredJobs: expired.length,
      purgedScreenshots: purged.length,
      failureAlertSent: alerted,
      volumeAlertSent: volumeAlerted,
      prunedJobs,
      archivedAnonDrafts: archivedAnonDrafts.length,
      elapsedMs,
    });
  } catch (err) {
    console.error('[cron:warm-db] failed:', safeDiagnosticErrorDetail(err));
    return NextResponse.json({ ok: false, error: 'cron_warm_failed' }, { status: 500 });
  }
}
