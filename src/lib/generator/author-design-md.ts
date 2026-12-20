/**
 * Phase 2 of the generation pipeline.
 *
 * Steps:
 *   writing-design-md     → Gemini Flash (direct, no fallback): canonical body
 *   persisting-design-md  → commit design.md (companion already running in parallel)
 *   linting               → @google/design.md linter parses & validates
 *   scoring               → coverage scorer derives 7 section scores
 *   ready_for_review /    → label the finished run (the draft stays private
 *   held_as_draft            until its owner submits it; re-runs keep status)
 *   done_unchecked        → DESIGN.md saved but lint/scoring failed to run
 *
 * A separate worker (not part of scrape-and-extract) for parallelism and
 * retry isolation: each worker has its own 300s Vercel budget and is resumed
 * on its own by the supervisor (see AGENTS.md: don't collapse workers).
 *
 * Phase 1 (scrape-and-extract) persists the brand object + trimmed scraped
 * markdown + draft bundleId onto generation_jobs.phase_payload, then enqueues
 * this worker and, for fresh runs, the companion-prompt worker (Phase 3) with a
 * thin { jobId }. Re-runs enqueue the companion from here, after the new
 * DESIGN.md is saved. Workers hydrate their inputs from the DB, so the
 * supervisor can resume either one after a dropped message without re-scraping.
 */
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { bundles, generationJobs } from '@/lib/db/schema';
import { generateDesignMd, appendWcagRows } from '@/lib/ai/generate-design-md';
import { dispatchReady } from '@/lib/generator/batch';
import { enqueueTask } from '@/lib/queue';
import { liveBundleWhere } from '@/lib/generator/bundle-guards';
import { publishedSlug } from '@/lib/generator/slug';
import { revalidateBundlePages } from '@/lib/generator/revalidate-bundle';
import type { TerminalStep } from '@/lib/generator/terminal-steps';
import { safeGenerationErrorDetail } from '@/lib/auth/job-access';
import { parseAuthorPhasePayload, type AuthorPhasePayload } from '@/lib/generator/phase-payload';
import { scoreFromLint } from '@/lib/generator/coverage';
import {
  lintDesignMd,
  renderAccessibilityAdvisory,
  renderLintSummary,
  type LintSummary,
} from '@/lib/generator/lint-design-md';
import { AUTO_PUBLISH_MIN_QUALITY, CHECKS_DID_NOT_RUN_NOTE, SUBMIT_MIN_QUALITY } from '@/lib/generator/owner-actions';
import { describeScreenshotCheck } from '@/lib/quality/screenshot-ready';
import { evaluateDesignMd, sectionScores, type QualityReport } from '@/lib/quality/evaluate-design-md';
import { TARGET_SCORE } from '@/lib/quality/refine-loop';
import { jevClientFromEnv, renderQualitySummary } from '@/lib/quality/server';
import { failGenerationJob, jobIsLive, RunNotLiveError, setJobStep as setJobStepShared } from '@/lib/generator/job-steps';
const TAG = 'author-design-md';
const setJobStep = (jobId: string, step: string, stamps?: Partial<typeof generationJobs.$inferInsert>) =>
  setJobStepShared(TAG, jobId, step, stamps);
const failJob = (jobId: string, step: string, err: unknown, batchId?: string | null, emptyDraftBundleId?: string | null) =>
  failGenerationJob({ tag: TAG, jobId, step, err, batchId, emptyDraftBundleId });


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
  // Set once scoring decides the version should be rewritten in the background.
  let refineAfter: { publishIfPasses: boolean } | null = null;

  await setJobStep(jobId, 'writing-design-md');
  let designMdContent: string;
  try {
    const generated = await generateDesignMd({
      brand,
      url,
      scrapedMarkdown,
      userFeedback,
      language: source?.language ?? null,
      measuredFacts: hydrated.measuredFacts ?? null,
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

  // The quality score: Jev's section-by-section review when TYPESAFE_API_KEY
  // is set (a second or two, run in parallel per section), else coverage.
  // A Jev failure never fails the run; coverage stands in.
  let quality: QualityReport | null = null;
  const jev = jevClientFromEnv();
  if (jev) {
    try {
      quality = await evaluateDesignMd(designMdContent, jev);
    } catch (err) {
      console.warn(`[author-design-md] job ${jobId} quality check failed; using coverage:`, safeGenerationErrorDetail(err));
    }
  }
  const score = quality ? quality.score : coverage.overall;
  const sections = quality ? sectionScores(quality) : null;

  // Quality bar for submitting to the library (same rule as
  // checkSubmitQuality in owner-actions.ts). It no longer moves anything by
  // itself: it only labels the finished job "ready_for_review" (can be
  // submitted) vs "held_as_draft". Re-runs (preserveStatus) keep the status.
  const shouldPromote = lintSummary.counts.errors === 0 && score >= SUBMIT_MIN_QUALITY;

  // Auto-publish jobs (bulk-upload and editor-initiated generations) publish
  // directly when they clear this bar. Below it they land in pending_review;
  // the background rewrite (refine-design-md) publishes them if it lifts the
  // score over the bar.
  // A screenshot that still shows a loader, blank screen or notice (Gate 0 in
  // scrape-and-extract) would be the library preview: hold it for an editor.
  const screenshotDoubtful = hydrated.screenshotCheck?.ready === false;
  const meetsAutoPublishBar =
    autoPublish &&
    !screenshotDoubtful &&
    lintSummary.counts.errors === 0 &&
    score >= AUTO_PUBLISH_MIN_QUALITY;

  // Below the target, the background worker rewrites the weak sections after
  // the user already has this version.
  refineAfter =
    quality && quality.score < TARGET_SCORE
      ? { publishIfPasses: autoPublish && !preserveStatus && !meetsAutoPublishBar && !screenshotDoubtful }
      : null;

  try {
    // Auto-published DESIGN.md files move from their unguessable draft address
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
        coverageScore: score,
        coverageColors: sections?.colors ?? coverage.colors,
        coverageTypography: sections?.typography ?? coverage.typography,
        coverageLayout: sections?.layout ?? coverage.layout,
        coverageElevation: sections?.elevation ?? coverage.elevation,
        coverageShapes: sections?.shapes ?? coverage.shapes,
        coverageComponents: sections?.components ?? coverage.components,
        coverageDosDonts: sections?.dosDonts ?? coverage.dosDonts,
        reviewNotes: [
          hydrated.screenshotCheck ? describeScreenshotCheck(hydrated.screenshotCheck) : null,
          renderLintSummary(lintSummary),
          quality ? renderQualitySummary({ report: quality, tokenChanges: hydrated.tokenCheck?.changes }) : null,
        ]
          .filter(Boolean)
          .join('\n\n'),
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

  async function finishJob(finalStep: TerminalStep): Promise<void> {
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
      .where(jobIsLive(jobId))
      .returning({ id: generationJobs.id })
      .then((rows) => {
        if (rows.length === 0) throw new RunNotLiveError(jobId);
      });

    // Show the finished DESIGN.md (or re-run) on its page right away.
    await revalidateBundlePages(bundleId);

    // Rewrite weak sections in the background; this version is already live.
    if (refineAfter) {
      await enqueueTask('refine-design-md', { jobId, bundleId, publishIfPasses: refineAfter.publishIfPasses }).catch((err) =>
        console.error(`[author-design-md] refine enqueue (${jobId}) failed:`, safeGenerationErrorDetail(err)),
      );
    }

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


