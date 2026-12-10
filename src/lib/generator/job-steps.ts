/**
 * Job bookkeeping shared by the pipeline workers (scrape-and-extract,
 * author-design-md). One copy, so the workers can't drift apart again.
 */
import { and, eq, isNull } from 'drizzle-orm';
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
