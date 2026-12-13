/**
 * Companion-prompt worker — runs in parallel with the design.md author step.
 * Phase 1 (scrape-and-extract) enqueues both this worker and the author worker
 * simultaneously (each a thin { jobId }) so the companion prompt can be ready
 * before Sonnet finishes writing DESIGN.md.
 *
 * Inputs (brand JSON, design styles, draft bundleId) are hydrated from
 * generation_jobs.phase_payload — not the finished DESIGN.md — because the
 * companion's job is to teach an AI tool how to apply the design tokens, and
 * the tokens live in the brand JSON.
 *
 * Best-effort: the supervisor never re-dispatches the companion (it only
 * resumes the scrape/author phases), so if phase_payload has already been
 * cleared by a completed author run, this skips and the bundle keeps its
 * placeholder companion. Flips companion_status to 'ready' on success or
 * 'failed' on error.
 */
import { and, eq, ne, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { bundles, generationJobs } from '@/lib/db/schema';
import { generateCompanionPrompt } from '@/lib/ai/generate-companion-prompt';
import { parseAuthorPhasePayload, type AuthorPhasePayload } from '@/lib/generator/phase-payload';
import { perf } from '@/lib/generator/perf-log';
import { safeGenerationErrorDetail } from '@/lib/auth/job-access';
import { revalidateBundlePages } from '@/lib/generator/revalidate-bundle';
import { isEconomyRun } from '@/lib/generator/economy-run';

const RETRY_IF_FAILED_WITHIN_MS = 25_000;
const RETRY_DELAY_MS = 3_000;

export interface GenerateCompanionPayload {
  jobId: string;
}

export async function runGenerateCompanion(payload: GenerateCompanionPayload): Promise<void> {
  const { jobId } = payload;
  const t0 = Date.now();

  const [jobRow] = await db
    .select({
      phasePayload: generationJobs.phasePayload,
      companionDoneAt: generationJobs.companionDoneAt,
      batchId: generationJobs.batchId,
    })
    .from(generationJobs)
    .where(eq(generationJobs.id, jobId))
    .limit(1);
  if (!jobRow) {
    console.error(`[generate-companion] job ${jobId} not found`);
    perf('companion.hydrate', 'skip', Date.now() - t0, { jobId, reason: 'job-not-found' });
    return;
  }

  let hydrated: AuthorPhasePayload;
  try {
    hydrated = parseAuthorPhasePayload(jobRow.phasePayload);
  } catch (err) {
    // phase_payload already consumed (author completed first) or malformed.
    // Companion is best-effort — leave the placeholder prompt in place.
    // A burst of these means the companion is losing the race to the author
    // clearing phase_payload, NOT a slow Sonnet call — the bundle is left at
    // companionStatus='pending' with no Sonnet attempt ever made.
    perf('companion.hydrate', 'skip', Date.now() - t0, {
      jobId,
      reason: 'payload-consumed-or-malformed',
    });
    console.warn(
      `[generate-companion] cannot hydrate phase_payload for job ${jobId}; skipping:`,
      safeGenerationErrorDetail(err),
    );
    return;
  }
  const { bundleId, brand, designStyles } = hydrated;

  const [bundle] = await db
    .select({
      id: bundles.id,
      title: bundles.title,
      companionStatus: bundles.companionStatus,
    })
    .from(bundles)
    .where(eq(bundles.id, bundleId))
    .limit(1);

  if (!bundle) {
    console.error(`[generate-companion] bundle ${bundleId} not found`);
    return;
  }
  // Idempotent per job (e.g. a retried queue message): skip once this job's
  // companion has finished. Not per bundle: a re-run writes a new companion
  // over a ready one, which stays visible until the new one replaces it.
  if (jobRow.companionDoneAt) return;

  await stampJob(jobId, { companionStartedAt: new Date() });

  try {
    const input = { brandName: bundle.title, brand, designStyles };
    // Awwwards backfill runs use the cheapest Claude model.
    const opts = { economy: await isEconomyRun(jobRow.batchId) };
    const attemptStart = Date.now();
    let companion: string;
    try {
      companion = await generateCompanionPrompt(input, opts);
    } catch (firstErr) {
      // One more full attempt, but only when the first failed fast (an
      // overload or bad response, not a hang): a second attempt's worst case
      // (~145s, see SONNET_TIMEOUT_MS) must still fit the 180s worker budget.
      if (Date.now() - attemptStart > RETRY_IF_FAILED_WITHIN_MS) throw firstErr;
      console.warn(
        `[generate-companion] first attempt failed for ${bundleId}; retrying once:`,
        safeGenerationErrorDetail(firstErr),
      );
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      companion = await generateCompanionPrompt(input, opts);
    }
    await db
      .update(bundles)
      .set({
        companionPrompt: companion,
        // Each new companion bumps the version (first run starts at 0 → 1);
        // in SQL so it never goes backwards after an admin regenerate.
        companionPromptVersion: sql`${bundles.companionPromptVersion} + 1`,
        companionPromptUpdatedAt: new Date(),
        companionStatus: 'ready',
        updatedAt: new Date(),
      })
      .where(eq(bundles.id, bundleId));
    await stampJob(jobId, { companionDoneAt: new Date() });
  } catch (err) {
    const message = safeGenerationErrorDetail(err);
    console.error(`[generate-companion] Sonnet failed for ${bundleId}:`, message);
    await markFailed(bundleId, message);
    await stampJob(jobId, { companionDoneAt: new Date() });
  }
  // Show the new companion (or its failure) on the page right away.
  await revalidateBundlePages(bundleId);
}

async function markFailed(bundleId: string, reason: string): Promise<void> {
  console.error(`[generate-companion] marking ${bundleId} failed:`, reason);
  await db
    .update(bundles)
    .set({ companionStatus: 'failed', updatedAt: new Date() })
    // A failed re-run keeps the companion that is already there and working.
    .where(and(eq(bundles.id, bundleId), ne(bundles.companionStatus, 'ready')));
}

async function stampJob(
  jobId: string,
  stamps: Partial<typeof generationJobs.$inferInsert>,
): Promise<void> {
  try {
    await db
      .update(generationJobs)
      .set({ ...stamps, updatedAt: new Date() })
      .where(eq(generationJobs.id, jobId));
  } catch (err) {
    console.warn('[generate-companion] telemetry stamp failed:', safeGenerationErrorDetail(err));
  }
}
