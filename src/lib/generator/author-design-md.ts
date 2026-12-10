/**
 * Phase 2 of the generation pipeline.
 *
 * Steps:
 *   writing-design-md     → Gemini Flash (direct, no fallback): canonical body
 *   persisting-design-md  → commit design.md (companion already running in parallel)
 *   linting               → @google/design.md linter parses & validates
 *   scoring               → coverage scorer derives 7 section scores
 *   ready_for_review      → promote bundle status (skipped on re-run)
 *
 * Split off from scrape-and-extract because the author call alone can
 * take 25-35s and was blowing past Vercel Hobby's 60s function cap when
 * combined with Firecrawl + Gemini in a single worker.
 *
 * Phase 1 (scrape-and-extract) persists the brand object + trimmed scraped
 * markdown + draft bundleId onto generation_jobs.phase_payload, then enqueues
 * this worker AND the companion-prompt worker (Phase 3) with a thin { jobId }.
 * Both run concurrently and hydrate their inputs from the DB, so the supervisor
 * can resume either one after a dropped message without re-scraping.
 */
import { and, eq, isNull, ne } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { bundles, generationJobs } from '@/lib/db/schema';
import { generateDesignMd, appendWcagRows } from '@/lib/ai/generate-design-md';
import { dispatchReady } from '@/lib/generator/batch';
import { enqueueTask } from '@/lib/queue';
import { liveBundleWhere } from '@/lib/generator/bundle-guards';
import { publishedSlug } from '@/lib/generator/slug';
import { revalidateBundlePages } from '@/lib/generator/revalidate-bundle';
import { safeGenerationErrorDetail } from '@/lib/auth/job-access';
import { parseAuthorPhasePayload, type AuthorPhasePayload } from '@/lib/generator/phase-payload';
import { scoreFromLint } from '@/lib/generator/coverage';
import {
  lintDesignMd,
  renderAccessibilityAdvisory,
  renderLintSummary,
  type LintSummary,
} from '@/lib/generator/lint-design-md';
import { CHECKS_DID_NOT_RUN_NOTE, SUBMIT_MIN_COVERAGE } from '@/lib/generator/owner-actions';

export interface AuthorDesignMdPayload {
  jobId: string;
}

export async function runAuthorDesignMd(payload: AuthorDesignMdPayload): Promise<void> {
  const { jobId } = payload;

  // Hydrate everything from the DB — the queue message is just { jobId }.
  // QStash retry guard — mirrors runScrapeAndExtract. If the prior invocation
  // already committed a terminal status (watchdog cleanup marked failed,
  // in-process failJob ran, or success path completed), bail. Without this, a
  // watchdog-failed invocation followed by a QStash retry re-runs the AI author
  // + lint + score and re-enqueues Phase 3 from scratch, burning credits and
  // overwriting bundle content.
  const [jobRow] = await db
    .select({
      status: generationJobs.status,
      userId: generationJobs.userId,
      url: generationJobs.url,
      autoPublish: generationJobs.autoPublish,
      targetBundleId: generationJobs.targetBundleId,
      batchId: generationJobs.batchId,
      phasePayload: generationJobs.phasePayload,
    })
    .from(generationJobs)
    .where(eq(generationJobs.id, jobId))
    .limit(1);
  if (!jobRow) throw new Error(`generation job ${jobId} not found`);
  if (jobRow.status !== 'queued' && jobRow.status !== 'running') return;

  const batchId = jobRow.batchId;
  const autoPublish = Boolean(jobRow.autoPublish);
  const isRerun = Boolean(jobRow.targetBundleId);
  // Editor-initiated re-runs (rerun-pipeline / bulk-rerun) are always
  // autoPublish=false and should preserve the bundle's curated status. A
  // bulk-upload re-run that lands on an existing personal draft is
  // autoPublish=true and must be allowed to promote like a fresh generation,
  // otherwise the draft would be refreshed but stay personal forever.
  const preserveStatus = isRerun && !autoPublish;
  const url = jobRow.url;
  const editorUserId: string | null = autoPublish ? (jobRow.userId ?? null) : null;

  let hydrated: AuthorPhasePayload;
  try {
    hydrated = parseAuthorPhasePayload(jobRow.phasePayload);
  } catch (err) {
    return failJob(jobId, 'hydrate-payload', err, batchId);
  }
  const { bundleId, brand, scrapedMarkdown, userFeedback, source, rerunBundleFields } = hydrated;

  await setJobStep(jobId, 'writing-design-md');
  let designMdContent: string;
  try {
    const generated = await generateDesignMd({
      brand,
      url,
      scrapedMarkdown,
      userFeedback,
      language: source?.language ?? null,
      provenance: {
        kind: source?.kind ?? (url?.startsWith('http') ? 'url' : 'upload'),
        sourceUrl: url?.startsWith('http') ? url : null,
        capturedUrl: source?.capturedUrl ?? null,
        generated: new Date().toISOString().slice(0, 10),
        language: source?.language ?? null,
      },
    });
    designMdContent = generated.content;
  } catch (err) {
    return failJob(jobId, 'writing-design-md', err, batchId, isRerun ? null : bundleId);
  }

  // Persist design.md. The companion worker is already running in parallel
  // (enqueued by Phase 1 alongside this worker), so we don't fire it here.
  try {
    await db
      .update(bundles)
      .set({
        designMd: designMdContent,
        // A re-run's new card fields (palette, colour, logo…) land together
        // with its DESIGN.md, never before it.
        ...(rerunBundleFields ?? {}),
        updatedAt: new Date(),
      })
      .where(eq(bundles.id, bundleId));
  } catch (err) {
    return failJob(jobId, 'persisting-design-md', err, batchId, isRerun ? null : bundleId);
  }

  await setJobStep(jobId, 'linting', { designMdDoneAt: new Date() });
  let lintSummary: LintSummary;
  try {
    lintSummary = await lintDesignMd(designMdContent);
  } catch (err) {
    // The DESIGN.md is already saved and usable: finish the run and say the
    // checks didn't run, rather than failing a run that produced a result.
    console.error(`[author-design-md] job ${jobId} lint failed; finishing without checks:`, safeGenerationErrorDetail(err));
    return finishUnchecked();
  }

  // Splice WCAG-derived don'ts back into the Do's and Don'ts table.
  // These are only knowable AFTER the linter runs on the generated content
  // (they come from contrast-ratio checks against the extracted colour tokens),
  // so they can't be fed to the author model upfront. We append them
  // programmatically with a ⚠️ WCAG prefix so they're clearly distinguished
  // from the AI-inferred rows.
  if (lintSummary.derivedDonts.length > 0) {
    designMdContent = appendWcagRows(designMdContent, lintSummary.derivedDonts);
    // Persist the updated content (WCAG rows appended).
    try {
      await db
        .update(bundles)
        .set({ designMd: designMdContent, updatedAt: new Date() })
        .where(eq(bundles.id, bundleId));
    } catch (err) {
      // Non-fatal: coverage scoring can proceed with the in-memory copy.
      console.warn('[author-design-md] failed to persist WCAG-appended design.md:', safeGenerationErrorDetail(err));
    }
  }

  await setJobStep(jobId, 'scoring', { lintDoneAt: new Date() });
  const coverage = scoreFromLint(lintSummary, designMdContent);

  // Quality bar for submitting to the library (same rule as
  // checkSubmitQuality in owner-actions.ts). It no longer moves anything by
  // itself: it only labels the finished job "ready_for_review" (can be
  // submitted) vs "held_as_draft". Re-runs (preserveStatus) keep the status.
  const shouldPromote = lintSummary.counts.errors === 0 && coverage.overall >= SUBMIT_MIN_COVERAGE;

  // Auto-publish jobs (bulk-upload and editor-initiated generations) publish
  // directly when they clear this coverage bar. Below it they land in
  // pending_review for editorial review.
  const AUTO_PUBLISH_COVERAGE_THRESHOLD = 60;
  const meetsAutoPublishBar =
    autoPublish &&
    lintSummary.counts.errors === 0 &&
    coverage.overall >= AUTO_PUBLISH_COVERAGE_THRESHOLD;

  try {
    // Auto-published design skills move from their unguessable draft address
    // to a clean public one.
    let publicSlug: string | null = null;
    if (!preserveStatus && meetsAutoPublishBar) {
      const [current] = await db.select({ slug: bundles.slug }).from(bundles).where(eq(bundles.id, bundleId)).limit(1);
      if (current) publicSlug = await publishedSlug(current.slug);
    }
    await db
      .update(bundles)
      .set({
        ...(publicSlug ? { slug: publicSlug } : {}),
        coverageScore: coverage.overall,
        coverageColors: coverage.colors,
        coverageTypography: coverage.typography,
        coverageLayout: coverage.layout,
        coverageElevation: coverage.elevation,
        coverageShapes: coverage.shapes,
        coverageComponents: coverage.components,
        coverageDosDonts: coverage.dosDonts,
        reviewNotes: renderLintSummary(lintSummary),
        accessibilityNotes: renderAccessibilityAdvisory(lintSummary),
        ...(preserveStatus
          ? {}
          : meetsAutoPublishBar
            ? {
                status: 'published' as const,
                submittedAt: new Date(),
                publishedAt: new Date(),
                reviewedAt: new Date(),
                reviewedBy: editorUserId,
                isCurated: true,
              }
            : autoPublish
              ? {
                  status: 'pending_review' as const,
                  submittedAt: new Date(),
                }
              : // Fresh runs stay the creator's private draft. Sending it to
                // the library is their call ("Submit to library"), allowed
                // once it clears the same quality bar (owner-actions.ts).
                {
                  status: 'personal' as const,
                  submittedAt: null,
                }),
        updatedAt: new Date(),
      })
      // A draft its owner deleted while this run was going stays deleted:
      // never move an archived bundle back to a live status.
      .where(liveBundleWhere(bundleId));
  } catch (err) {
    console.error(`[author-design-md] job ${jobId} scoring failed; finishing without checks:`, safeGenerationErrorDetail(err));
    return finishUnchecked();
  }

  return finishJob(
    preserveStatus
      ? 'rerun_complete'
      : meetsAutoPublishBar
        ? 'published'
        : autoPublish
          ? 'held_for_review'
          : shouldPromote
            ? 'ready_for_review'
            : 'held_as_draft',
  );

  /** The DESIGN.md is saved but the quality checks could not run. */
  async function finishUnchecked(): Promise<void> {
    await db
      .update(bundles)
      .set({
        reviewNotes: CHECKS_DID_NOT_RUN_NOTE,
        updatedAt: new Date(),
      })
      .where(liveBundleWhere(bundleId))
      .catch((err) => console.warn('[author-design-md] could not mark checks as not run:', safeGenerationErrorDetail(err)));
    return finishJob('done_unchecked');
  }

  async function finishJob(finalStep: string): Promise<void> {
    await db
      .update(generationJobs)
      .set({
        status: 'completed',
        currentStep: finalStep,
        resultBundleId: bundleId,
        imageData: null,
        // Keep a slim payload (no page text) instead of clearing it: the
        // companion worker reads brand + styles from it and may start after this
        // worker finishes. Clearing it here left the companion "pending" forever.
        phasePayload: { ...hydrated, scrapedMarkdown: '' },
        updatedAt: new Date(),
      })
      .where(eq(generationJobs.id, jobId));

    // Show the finished DESIGN.md (or re-run) on its page right away.
    await revalidateBundlePages(bundleId);

    // Re-runs write the companion only now, after the new DESIGN.md is in, so a
    // failed re-run never pairs the old DESIGN.md with a new companion.
    if (isRerun) {
      await enqueueTask('generate-companion', { jobId }).catch((err) =>
        console.error(`[author-design-md] companion enqueue after re-run (${jobId}) failed:`, safeGenerationErrorDetail(err)),
      );
    }

    // Batch job done → free its slot and refill immediately. Best-effort; the
    // supervisor cron backstops this if the call is lost.
    if (batchId) {
      await dispatchReady().catch((dispatchErr) =>
        console.error(
          `[author-design-md] dispatchReady after complete (${jobId}) failed:`,
          safeGenerationErrorDetail(dispatchErr),
        ),
      );
    }
  }
}

async function setJobStep(
  jobId: string,
  step: string,
  stamps?: Partial<typeof generationJobs.$inferInsert>,
): Promise<void> {
  try {
    await db
      .update(generationJobs)
      .set({ status: 'running', currentStep: step, updatedAt: new Date(), ...stamps })
      .where(eq(generationJobs.id, jobId));
  } catch (err) {
    if (!stamps) throw err;
    console.warn(
      `[author-design-md] setJobStep with stamps failed (${safeGenerationErrorDetail(err)}) — retrying without telemetry columns`,
    );
    await db
      .update(generationJobs)
      .set({ status: 'running', currentStep: step, updatedAt: new Date() })
      .where(eq(generationJobs.id, jobId));
  }
}

async function failJob(
  jobId: string,
  step: string,
  err: unknown,
  batchId?: string | null,
  emptyDraftBundleId?: string | null,
): Promise<void> {
  const message = safeGenerationErrorDetail(err);
  console.error(`[author-design-md] job ${jobId} failed at ${step}:`, message);
  if (emptyDraftBundleId) await archiveEmptyDraft(emptyDraftBundleId);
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
  if (batchId) {
    await dispatchReady().catch((dispatchErr) =>
      console.error(
        `[author-design-md] dispatchReady after fail (${jobId}) failed:`,
        safeGenerationErrorDetail(dispatchErr),
      ),
    );
  }
}

// A fresh generation that fails before any DESIGN.md is saved leaves a
// content-less personal draft. That draft holds the URL's unique slot, so
// every later attempt by anyone would be refused. Archive it — only while it
// is still empty and personal, so a real bundle is never touched.
async function archiveEmptyDraft(bundleId: string): Promise<void> {
  try {
    await db
      .update(bundles)
      .set({ status: 'archived', updatedAt: new Date() })
      .where(and(eq(bundles.id, bundleId), eq(bundles.status, 'personal'), isNull(bundles.designMd)));
  } catch (err) {
    console.error(`[author-design-md] archiving empty draft ${bundleId} failed:`, safeGenerationErrorDetail(err));
  }
}
