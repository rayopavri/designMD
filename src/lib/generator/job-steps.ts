/**
 * Job bookkeeping shared by the pipeline workers (scrape-and-extract,
 * author-design-md) and the routes that start runs. One copy, so they can't
 * drift apart again.
 */
import { and, eq, inArray, isNull, lte, or } from 'drizzle-orm';
import { RUN_LEASE_MS } from './run-timing';
import { db } from '@/lib/db/client';
import { bundles, generationJobs } from '@/lib/db/schema';
import { dispatchReady } from '@/lib/generator/batch';
import { safeGenerationErrorDetail } from '@/lib/auth/job-access';

type JobStamps = Partial<typeof generationJobs.$inferInsert>;

/** Marks the job running at `step`, with optional per-stage timestamps. */
export async function setJobStep(tag: string, jobId: string, step: string, stamps?: JobStamps): Promise<void> {
  try {
    await db
      .update(generationJobs)
      .set({ status: 'running', currentStep: step, updatedAt: new Date(), ...stamps })
      .where(eq(generationJobs.id, jobId));
  } catch (err) {
    // If the per-stage telemetry columns don't exist yet (migration not
    // applied), retry without stamps so the pipeline keeps moving. Only bail
    // if even the bare update fails.
    if (!stamps) throw err;
    console.warn(
      `[${tag}] setJobStep with stamps failed (${safeGenerationErrorDetail(err)}) — retrying without telemetry columns`,
    );
    await db
      .update(generationJobs)
      .set({ status: 'running', currentStep: step, updatedAt: new Date() })
      .where(eq(generationJobs.id, jobId));
  }
}

/**
 * Fails the job at `step`. Optionally archives the empty draft the run made
 * (so it doesn't block the address), and refills a batch slot.
 */
export async function failGenerationJob(input: {
  tag: string;
  jobId: string;
  step: string;
  err: unknown;
  batchId?: string | null;
  emptyDraftBundleId?: string | null;
}): Promise<void> {
  const { tag, jobId, step, err, batchId, emptyDraftBundleId } = input;
  const message = safeGenerationErrorDetail(err);
  console.error(`[${tag}] job ${jobId} failed at ${step}:`, message);
  if (emptyDraftBundleId) await archiveEmptyDraft(tag, emptyDraftBundleId);
  await db
    .update(generationJobs)
    .set({
      status: 'failed',
      errorStep: step,
      errorMessage: message.slice(0, 1000),
      phasePayload: null,
      // An uploaded screenshot is only needed while the run is going.
      imageData: null,
      updatedAt: new Date(),
    })
    .where(eq(generationJobs.id, jobId));
  // Batch job failed → its slot is free. Refill now rather than waiting for
  // the next cron tick. Best-effort: the supervisor backstops this.
  if (batchId) {
    await dispatchReady().catch((dispatchErr) =>
      console.error(`[${tag}] dispatchReady after fail (${jobId}) failed:`, safeGenerationErrorDetail(dispatchErr)),
    );
  }
}

// A fresh generation that fails before any DESIGN.md is saved leaves a
// content-less personal draft that would block its address. Archive it, only
// while it is still empty and personal, so a real bundle is never touched.
async function archiveEmptyDraft(tag: string, bundleId: string): Promise<void> {
  try {
    await db
      .update(bundles)
      .set({ status: 'archived', updatedAt: new Date() })
      .where(and(eq(bundles.id, bundleId), eq(bundles.status, 'personal'), isNull(bundles.designMd)));
  } catch (err) {
    console.error(`[${tag}] archiving empty draft ${bundleId} failed:`, safeGenerationErrorDetail(err));
  }
}

/**
 * A run whose queue message never went out would sit "queued" and block
 * re-runs, Submit and Publish until the cleanup cron expired it. Mark it
 * failed at once. Never throws: the caller is already answering with an error.
 */
export async function failUnqueuedJob(tag: string, jobId: string): Promise<void> {
  try {
    await db
      .update(generationJobs)
      .set({
        status: 'failed',
        errorStep: 'enqueueing',
        errorMessage: 'Could not queue the run',
        imageData: null,
        updatedAt: new Date(),
      })
      .where(eq(generationJobs.id, jobId));
  } catch (err) {
    console.error(`[${tag}] could not mark unqueued job failed:`, safeGenerationErrorDetail(err));
  }
}

/**
 * Runs for this bundle that are queued/running but silent past the lease are
 * dead. Mark them failed before starting a replacement, so a late wake-up can
 * never write over the new run.
 */
export async function supersedeDeadRuns(bundleId: string, reason: string): Promise<void> {
  await db
    .update(generationJobs)
    .set({ status: 'failed', errorStep: 'watchdog-superseded', errorMessage: reason, updatedAt: new Date() })
    .where(
      and(
        or(eq(generationJobs.targetBundleId, bundleId), eq(generationJobs.resultBundleId, bundleId)),
        inArray(generationJobs.status, ['queued', 'running']),
        lte(generationJobs.updatedAt, new Date(Date.now() - RUN_LEASE_MS)),
      ),
    );
}
