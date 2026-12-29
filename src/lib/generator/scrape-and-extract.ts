/**
 * Pipeline worker Phase 1 — scrape + extract + persist draft bundle.
 *
 * Steps:
 *   scraping             → Firecrawl renders the URL
 *   parsing-computed     → pull CSS vars + dominant hexes + tailwind classes
 *   extracting           → Gemini Flash (vision + computed): structured tokens
 *   resolving-orphans    → wire unmounted color/typography tokens
 *   persisting           → write draft bundle (status=personal, unguessable slug)
 *
 * Phase 2 (Gemini DESIGN.md + lint + score) lives in author-design-md.ts and
 * Phase 3 (Claude companion prompt) in generate-companion-task.ts; they are
 * separate workers for parallelism and retry isolation. Phase 1 persists its
 * outputs (brand, trimmed markdown, draft bundleId) onto
 * generation_jobs.phase_payload, sets phase='author', then enqueues Phase 2
 * (and Phase 3 for fresh runs) with a thin { jobId }. Those workers hydrate from
 * the DB, so a dropped message is recovered by the supervisor as a resume of
 * the current phase — never a re-scrape.
 */
import { normalizePageLanguage } from '@/lib/ai/provenance';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { isUniqueViolation } from '@/lib/db/errors';
import { bundles, categories, generationJobs } from '@/lib/db/schema';
import { isEconomyRun } from '@/lib/generator/economy-run';
import {
  extractBrandFromImage,
  extractBrandFromMarkdown,
  fetchScreenshotImage,
  pickScreenshotFrame,
  type ExtractedBrand,
  type ScreenshotImage,
} from '@/lib/ai/gemini';
import { captureFrames, mergePageText, scrapeUrlSmart, type ScrapeResult } from '@/lib/ai/firecrawl';
import { describeGates, replacedThePage } from '@/lib/ai/live-capture';
import { FRAME_PICK_TIMEOUT_MS, takeLiveScreenshot } from '@/lib/generator/live-screenshot';
import { enqueueTask } from '@/lib/queue';
import {
  extractComputedStyles,
  type ComputedStyleSnapshot,
} from '@/lib/generator/extract-computed-styles';
import { resolveOrphans } from '@/lib/generator/resolve-orphans';
import {
  analyzeMeasurement,
  factsForAuthor,
  factsForExtraction,
  type MeasuredFacts,
} from '@/lib/generator/measure-analysis';
import { collectEvidence, verifyConfidence } from '@/lib/generator/verify-confidence';
import { applyFontFeatures } from '@/lib/generator/font-features';
import { extractDomain } from '@/lib/generator/url';
import { draftSlug } from '@/lib/generator/slug';
import type { AuthorPhasePayload, RerunBundleFields } from '@/lib/generator/phase-payload';
import { safeGenerationErrorDetail } from '@/lib/auth/job-access';
import { jevClientFromEnv } from '@/lib/quality/server';
import { applyTokenChanges, prepareScreenshot, verifyTokens } from '@/lib/quality/verify-tokens';
import { checkScreenshot } from '@/lib/quality/screenshot-ready';
import { perf } from '@/lib/generator/perf-log';
import { safeDiagnosticUrl } from '@/lib/security/diagnostics';
import { storeUploadedScreenshot } from '@/lib/storage/screenshots';
import { storeUploadSource } from '@/lib/storage/upload-sources';
import { failGenerationJob, jobIsLive, RunNotLiveError, setJobStep as setJobStepShared } from '@/lib/generator/job-steps';
const TAG = 'scrape-and-extract';
const setJobStep = (jobId: string, step: string, stamps?: Partial<typeof generationJobs.$inferInsert>) =>
  setJobStepShared(TAG, jobId, step, stamps);
const failJob = (jobId: string, step: string, err: unknown, batchId?: string | null) =>
  failGenerationJob({ tag: TAG, jobId, step, err, batchId });


// QStash payloads are capped at 1MB. Trim the scraped markdown before
// passing to Phase 2 — design.md authoring only needs a representative
// chunk of the page text. 40k chars ≈ 10k tokens which is plenty for
// Sonnet's context.
const PHASE_2_MARKDOWN_CAP = 40_000;

// Fresh runs map the site without a search filter: scrapeUrlSmart picks
// subpages by page type (pricing, product, signup, brand…), and a design-word
// search would hide those pages. Exported so scripts/bench-generation.ts
// scrapes exactly as fresh runs do.
export const FRESH_RUN_SEARCH_QUERY: string | undefined = undefined;

// The second capture (≤ 92s live) and pick (≤ 20s) only start while the run is
// this young, so extraction (≤ 90s) still finishes inside the 290s watchdog.
const FRAMES_START_BY_MS = 75_000;
// A live session that fails this fast is followed by the frames scrape (≤ ~73s).
const LIVE_FALLBACK_WITHIN_MS = 15_000;
// Less visible text than this isn't worth replacing the first scrape's.
const MIN_LIVE_TEXT = 200;

export interface ScrapeAndExtractPayload {
  jobId: string;
  /** On re-runs: free-text editor feedback about what was wrong last time. Threaded into
   *  Gemini extraction and forwarded to the author worker. Ephemeral to this run (payload-only). */
  feedback?: string;
  /** Take the screenshot in a live browser session even if the first one looks
   *  fine: set by Re-capture, where an editor said it doesn't. Payload-only. */
  live?: boolean;
}

export async function runScrapeAndExtract(payload: ScrapeAndExtractPayload): Promise<void> {
  const { jobId, feedback, live = false } = payload;
  const runStartedAt = Date.now();

  const [job] = await db
    .select()
    .from(generationJobs)
    .where(eq(generationJobs.id, jobId))
    .limit(1);
  if (!job) throw new Error(`generation job ${jobId} not found`);
  if (job.status !== 'queued' && job.status !== 'running') return;

  const isUpload = job.sourceType === 'upload';

  // ─── 0. Coverage gap analysis (re-run mode only) ─────────
  // Load the existing bundle's per-section scores and derive focused hints
  // for Gemini. (Subpages are chosen by page type, not by these gaps.)
  let gapHints: string | undefined;

  if (!isUpload && job.targetBundleId) {
    const [cov] = await db
      .select({
        coverageColors: bundles.coverageColors,
        coverageTypography: bundles.coverageTypography,
        coverageLayout: bundles.coverageLayout,
        coverageElevation: bundles.coverageElevation,
        coverageShapes: bundles.coverageShapes,
        coverageComponents: bundles.coverageComponents,
        coverageDosDonts: bundles.coverageDosDonts,
      })
      .from(bundles)
      .where(eq(bundles.id, job.targetBundleId))
      .limit(1);

    if (cov) {
      const GAP_THRESHOLD = 40;
      const gaps: string[] = [];

      if ((cov.coverageColors ?? 0) < GAP_THRESHOLD) {
        gaps.push('- Colors: extract more role-bound tokens (primary, secondary, neutral, surface, error, etc.) with hex values and rationale');
      }
      if ((cov.coverageTypography ?? 0) < GAP_THRESHOLD) {
        gaps.push('- Typography: identify display, headline, body, label scale levels with font families, sizes, and weights');
      }
      if ((cov.coverageLayout ?? 0) < GAP_THRESHOLD) {
        gaps.push('- Layout: describe grid system, max-width, spacing rhythm, responsive breakpoints');
      }
      if ((cov.coverageShapes ?? 0) < GAP_THRESHOLD) {
        gaps.push('- Shapes: extract border-radius tokens at each scale (sm, md, lg, full)');
      }
      if ((cov.coverageComponents ?? 0) < GAP_THRESHOLD) {
        gaps.push('- Components: identify buttons, cards, inputs, badges, navigation with full token specs');
      }

      if (gaps.length > 0) {
        gapHints = gaps.join('\n');
      }
    }
  }

  let scrape: ScrapeResult;
  let brand: ExtractedBrand;
  // The page's most-used CSS colours: extra candidates for the screenshot check.
  let pageHexes: string[] = [];
  // Downloaded once and shared by the extraction call and the screenshot check.
  let screenshotImage: ScreenshotImage | null = null;
  // Facts from the in-browser measurement; null for uploads or when it failed.
  let facts: MeasuredFacts | null = null;
  let computedForEvidence: ComputedStyleSnapshot | null = null;
  // Gate 0's outcome, kept for the reviewer and the auto-publish decision.
  let screenshotCheck: AuthorPhasePayload['screenshotCheck'];
  // A live capture's frame: bytes with no URL, stored directly at the end.
  let liveImage: ScreenshotImage | null = null;

  if (isUpload) {
    // ─── 1u. Process uploaded image ────────────────────
    await setJobStep(jobId, 'processing-image');
    if (!job.imageData || !job.imageMimeType || !job.brandName) {
      return failJob(
        jobId,
        'processing-image',
        new Error('Upload job missing imageData / imageMimeType / brandName'),
        job.batchId,
      );
    }
    // Synthesise a scrape-shaped object so the rest of the pipeline
    // (writeDraftBundle, designMd context) doesn't need an upload branch.
    scrape = {
      url: job.url,
      title: job.brandName,
      description: '',
      markdown: '',
      html: null,
      screenshotUrl: null,
      ogImageUrl: null,
      brandLogoUrl: null,
      language: null,
      statusCode: null,
      branding: null,
      measured: null,
    };

    // ─── 2u. Gemini image-only extraction ──────────────
    await setJobStep(jobId, 'extracting');
    try {
      brand = await extractBrandFromImage({
        brandName: job.brandName,
        imageBase64: job.imageData,
        imageMimeType: job.imageMimeType,
      });
    } catch (err) {
      return failJob(jobId, 'extracting', err, job.batchId);
    }
  } else {
    // ─── 1. Scrape ───────────────────────────────────
    await setJobStep(jobId, 'scraping');
    try {
      // Awwwards backfill runs skip a bot-blocked site instead of paying for
      // the enhanced-proxy retry.
      const economy = await isEconomyRun(job.batchId);
      scrape = await scrapeUrlSmart(job.url, {
        searchQuery: FRESH_RUN_SEARCH_QUERY,
        escalateBlocked: !economy,
      });
    } catch (err) {
      // An anti-bot block (Cloudflare/Turnstile/DataDome) is not a transient
      // failure — surface an actionable message pointing at the manual
      // screenshot-upload path instead of the raw scrape error.
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('SITE_UNSUPPORTED')) {
        return failJob(
          jobId,
          'scraping-unsupported',
          new Error('The scraping provider does not support this site. Upload a screenshot instead.'),
          job.batchId,
        );
      }
      if (msg.includes('SITE_NOT_FOUND')) {
        return failJob(jobId, 'scraping-not-found', new Error('The page returned 404/410.'), job.batchId);
      }
      if (msg.includes('SITE_DOWN')) {
        return failJob(jobId, 'scraping-site-down', new Error('The site returned a server error.'), job.batchId);
      }
      if (msg.includes('SITE_BLOCKED')) {
        return failJob(
          jobId,
          'scraping-blocked',
          new Error(
            'This site blocks automated access (anti-bot protection). Upload a screenshot instead to generate from an image.',
          ),
          job.batchId,
        );
      }
      return failJob(jobId, 'scraping', err, job.batchId);
    }

    // ─── 1b. Is the screenshot the real page? (Jev) ─────
    // The capture already waited for the page to settle. Jev looks once; if it
    // sees a loading screen, blank screen, notice or covering popup, one live
    // browser session clears what is in the way and takes a few frames, and
    // Gemini Flash-Lite picks the one that shows the page. At most one Jev call,
    // one capture and one pick: no
    // loop. Every failure keeps the first capture and moves on.
    if (scrape.screenshotUrl) {
      const t0 = Date.now();
      screenshotImage = await fetchScreenshotImage(scrape.screenshotUrl).catch(() => null);
      perf('extract.screenshot', screenshotImage ? 'ok' : 'err', Date.now() - t0, { jobId });
    }
    const gate = screenshotImage ? jevClientFromEnv(15_000) : null;
    if (gate && screenshotImage) {
      await setJobStep(jobId, 'checking-screenshot');
      const t0 = Date.now();
      try {
        const verdict = await checkScreenshot({ client: gate, screenshotJpeg: await prepareScreenshot(screenshotImage.bytes) });
        perf('extract.screenshot-check', 'ok', Date.now() - t0, { jobId, ready: verdict.ready, kind: verdict.kind });
        if (!verdict.ready) {
          screenshotCheck = { model: verdict.model, firstCapture: verdict.kind, p: Number(verdict.pPage.toFixed(2)), ready: false };
        }
      } catch (err) {
        perf('extract.screenshot-check', 'err', Date.now() - t0, { jobId, error: safeGenerationErrorDetail(err) });
      }
    }
    if (screenshotCheck || live) {
      if (Date.now() - runStartedAt > FRAMES_START_BY_MS) {
        if (screenshotCheck) screenshotCheck.skipped = 'no time left for a second capture';
      } else {
        await setJobStep(jobId, 'checking-screenshot');
        const recovered = await recoverScreenshot(jobId, scrape.finalUrl ?? scrape.url);
        if (screenshotCheck) {
          if (!recovered) screenshotCheck.skipped = 'the second capture failed';
          else {
            screenshotCheck.frames = recovered.frameCount;
            screenshotCheck.shows = recovered.shows;
            if (recovered.gates) screenshotCheck.gates = recovered.gates;
            if (recovered.chosen) {
              screenshotCheck.pickedFrame = recovered.chosen.frame;
              screenshotCheck.ready = true;
            }
          }
        }
        if (recovered?.chosen) {
          const { image, url, measured, html, pageText } = recovered.chosen;
          screenshotImage = image;
          liveImage = url ? null : image;
          scrape = {
            ...scrape,
            screenshotUrl: url,
            measured: measured ?? scrape.measured,
            html: html ?? scrape.html,
            // Taken by the first visit, before the page was reached.
            views: (scrape.views ?? []).filter((v) => v.kind !== 'below-fold'),
            // The first visit only got as far as an age check, country picker
            // or enter screen: what it read describes that screen.
            ...(pageText !== null
              ? {
                  markdown: pageText.length >= MIN_LIVE_TEXT ? mergePageText(pageText, []) : scrape.markdown,
                  branding: measured ? null : scrape.branding,
                  mobileMeasured: null,
                  views: [],
                }
              : {}),
          };
        }
      }
    }
    // A screenshot that still isn't the page would mislead extraction and the
    // token check: work from the page text and measurement only.
    const screenshotUsable = screenshotCheck?.ready !== false;

    // ─── 2. Parse computed styles ────────────────────
    await setJobStep(jobId, 'parsing-computed', { firecrawlDoneAt: new Date() });
    let computed: ComputedStyleSnapshot;
    try {
      computed = extractComputedStyles(scrape.html ?? '');
      pageHexes = computed.dominantHexes;
    } catch (err) {
      return failJob(jobId, 'parsing-computed', err, job.batchId);
    }
    computedForEvidence = computed;
    // Never fatal: without facts the run continues on branding + static CSS.
    if (scrape.measured) {
      const t0 = Date.now();
      try {
        facts = analyzeMeasurement(scrape.measured, scrape.mobileMeasured);
        perf('extract.facts', 'ok', Date.now() - t0, {
          jobId,
          colors: facts.colors.length,
          styles: facts.typography.styles.length,
          absent: facts.absent.length,
        });
      } catch (err) {
        perf('extract.facts', 'err', Date.now() - t0, { jobId, error: safeGenerationErrorDetail(err) });
      }
    }

    // ─── 3. Gemini extraction ────────────────────────
    await setJobStep(jobId, 'extracting');
    // Never fatal: without the screenshot, extraction is text-only and the
    // token check is skipped.
    if (!screenshotUsable) screenshotImage = null;
    try {
      brand = await extractBrandFromMarkdown({
        url: job.url,
        title: scrape.title,
        description: scrape.description,
        markdown: scrape.markdown,
        screenshotUrl: screenshotUsable ? scrape.screenshotUrl : null,
        screenshotImage,
        // Further-down shots come from the first visit: when that one showed a
        // loader or blank screen, so do they.
        views: (scrape.views ?? []).filter((v) => !(screenshotCheck && v.kind === 'below-fold')),
        computed,
        measuredFacts: facts ? factsForExtraction(facts) : null,
        branding: scrape.branding,
        gapHints,
        userFeedback: feedback,
      });
    } catch (err) {
      return failJob(jobId, 'extracting', err, job.batchId);
    }
  }

  // ─── 3b. Deterministic orphan resolution ─────────────
  // Auto-synthesise components for any color/typography token Gemini didn't
  // wire into a component. Cheap, runs in-process, kills the most common
  // linter warning category.
  await setJobStep(jobId, 'resolving-orphans', { geminiExtractDoneAt: new Date() });
  try {
    // Measured OpenType features (ss01, tnum…) onto the type tokens, before
    // orphan resolution so a new tabular level gets a component too.
    if (scrape.measured) brand = applyFontFeatures(brand, scrape.measured);
    brand = resolveOrphans(brand);
  } catch (err) {
    return failJob(jobId, 'resolving-orphans', err, job.batchId);
  }

  // ─── 3b1. Check confidence labels against the measurement ──
  // A value the page shows becomes `observed`; an `observed` claim the page
  // doesn't show becomes `inferred`. Skipped without a measurement.
  if (scrape.measured) {
    try {
      const checked = verifyConfidence(
        brand,
        collectEvidence({ measurement: scrape.measured, computed: computedForEvidence, branding: scrape.branding }),
      );
      brand = checked.brand;
      perf('extract.confidence', 'ok', 0, { jobId, upgraded: checked.upgraded, downgraded: checked.downgraded });
    } catch (err) {
      perf('extract.confidence', 'err', 0, { jobId, error: safeGenerationErrorDetail(err) });
    }
  }

  // ─── 3b2. Screenshot check (Jev) ─────────────────────
  // Corrects tokens the screenshot clearly contradicts (main button colour,
  // light/dark, button corners). Best-effort with a short budget: any failure
  // keeps the extraction as it is.
  let tokenCheck: AuthorPhasePayload['tokenCheck'];
  const jev = !isUpload && screenshotImage ? jevClientFromEnv(15_000) : null;
  if (jev && screenshotImage) {
    await setJobStep(jobId, 'verifying-tokens');
    const t0 = Date.now();
    try {
      const jpeg = await prepareScreenshot(screenshotImage.bytes);
      const report = await verifyTokens({ client: jev, brand, screenshotJpeg: jpeg, pageHexes });
      if (report.changes.length > 0) brand = applyTokenChanges(brand, report.changes);
      tokenCheck = { model: report.model, changes: report.changes };
      perf('extract.token-check', 'ok', Date.now() - t0, { jobId, changes: report.changes.length });
    } catch (err) {
      perf('extract.token-check', 'err', Date.now() - t0, { jobId, error: safeGenerationErrorDetail(err) });
    }
  }

  // ─── 3c. Sparse-extraction guard ─────────────────────
  // Fail fast if Gemini returned too few tokens to produce a meaningful
  // DESIGN.md. Without this check, the author step silently writes a
  // near-empty spec that scores below 40 and stays invisible in the library.
  if (brand.colors.length < 3 || brand.typography.length < 2) {
    return failJob(
      jobId,
      'extracting-sparse',
      new Error(
        `Sparse extraction: ${brand.colors.length} color(s), ${brand.typography.length} typography token(s) — insufficient to author a meaningful DESIGN.md`,
      ),
      job.batchId,
    );
  }

  // ─── 4. Persist draft bundle ──────────────────────────
  await setJobStep(jobId, 'persisting');
  let bundleId: string;
  let rerunBundleFields: RerunBundleFields | undefined;
  try {
    ({ bundleId, rerunBundleFields } = await writeDraftBundle({ job, scrape, brand }));
  } catch (err) {
    // Another run for the same website created its draft first. Stop here
    // instead of writing into a draft this job didn't create.
    if (err instanceof DuplicateActiveBundleError) {
      return failJob(jobId, 'persisting-duplicate', err, job.batchId);
    }
    return failJob(jobId, 'persisting', err, job.batchId);
  }

  // ─── 5. Persist phase payload + hand off to Phase 2 / Phase 3 ────
  // Durably store everything the later workers need (trimmed markdown, brand,
  // draft bundleId, editor feedback) on the job row and advance phase→'author'
  // BEFORE enqueuing. Once this commits, the job is recoverable: if either
  // enqueue is lost, the supervisor re-enqueues phase 'author' with { jobId }
  // and the worker hydrates from phase_payload — no re-scrape.
  const phasePayload: AuthorPhasePayload = {
    bundleId,
    brand,
    scrapedMarkdown: scrape.markdown.slice(0, PHASE_2_MARKDOWN_CAP),
    designStyles: brand.designStyles ?? [],
    userFeedback: feedback ?? null,
    source: isUpload
      ? { kind: 'upload', capturedUrl: null }
      : {
          kind: 'url',
          capturedUrl: scrape.finalUrl ?? null,
          language: normalizePageLanguage(scrape.language),
        },
    ...(rerunBundleFields ? { rerunBundleFields } : {}),
    ...(tokenCheck ? { tokenCheck } : {}),
    ...(screenshotCheck ? { screenshotCheck } : {}),
    ...(facts ? { measuredFacts: factsForAuthor(facts) } : {}),
  };
  try {
    const saved = await db
      .update(generationJobs)
      .set({ phase: 'author', phasePayload, status: 'running', updatedAt: new Date() })
      .where(jobIsLive(jobId))
      .returning({ id: generationJobs.id });
    if (saved.length === 0) throw new RunNotLiveError(jobId);
  } catch (err) {
    return failJob(jobId, 'persisting', err, job.batchId);
  }

  // Author enqueue is required (no DESIGN.md without it). Companion enqueue is
  // best-effort — if QStash hiccups we log and continue; the supervisor will
  // re-dispatch the author phase and the bundle keeps its placeholder
  // companion until that worker runs.
  try {
    await enqueueTask('author-design-md', { jobId });
  } catch (err) {
    return failJob(jobId, 'enqueueing-author', err, job.batchId);
  }
  // Re-runs get their companion from the author worker once the new
  // DESIGN.md is saved, so the two always match (author-design-md.ts).
  try {
    if (!job.targetBundleId) await enqueueTask('generate-companion', { jobId });
  } catch (err) {
    console.error('[scrape-and-extract] failed to enqueue companion task:', safeGenerationErrorDetail(err));
    // Continue — the bundle has a placeholder companion; the worker can be
    // retried later or run from author-design-md as a future fallback.
  }

  // Best-effort: persist the uploaded screenshot as the detail hero, the same
  // way URL runs get a captured one. Inline (one resize + upload): the image is
  // already here and too large to pass through the queue. Never fatal.
  // The original image is kept too (private bucket), so the skill can be re-run.
  if (isUpload && job.imageData) {
    const t0 = Date.now();
    const [url, sourcePath] = await Promise.all([
      storeUploadedScreenshot({ imageBase64: job.imageData, key: bundleId }),
      job.imageMimeType
        ? storeUploadSource({ bundleId, imageBase64: job.imageData, mimeType: job.imageMimeType })
        : Promise.resolve(null),
    ]);
    if (url || sourcePath) {
      await db
        .update(bundles)
        .set({
          ...(url ? { previewImageUrl: url } : {}),
          ...(sourcePath ? { sourceImagePath: sourcePath } : {}),
        })
        .where(eq(bundles.id, bundleId))
        .catch((err) => console.error('[scrape-and-extract] saving upload images failed:', safeGenerationErrorDetail(err)));
    }
    perf('extract.upload-images', url && sourcePath ? 'ok' : 'err', Date.now() - t0, {
      jobId,
      preview: Boolean(url),
      source: Boolean(sourcePath),
    });
  }

  // Best-effort: capture + persist an above-the-fold screenshot for the detail
  // hero. Fully off the critical path — skipped for scrapes that returned no
  // screenshot; a failure to enqueue never affects generation.
  // A re-run whose screenshot isn't the page keeps the bundle's current image.
  const keepCurrent = Boolean(job.targetBundleId) && screenshotCheck?.ready === false;
  if (liveImage) {
    // Versioned key: the old path is cached as immutable.
    const url = await storeUploadedScreenshot({
      imageBase64: Buffer.from(liveImage.bytes).toString('base64'),
      key: `${bundleId}-${Date.now()}`,
    });
    if (url) {
      await db
        .update(bundles)
        .set({ previewImageUrl: url })
        .where(eq(bundles.id, bundleId))
        .catch((err) => console.error('[scrape-and-extract] saving live screenshot failed:', safeGenerationErrorDetail(err)));
    }
  } else if (!isUpload && scrape.screenshotUrl && !keepCurrent) {
    try {
      await enqueueTask('capture-screenshot', { bundleId, screenshotUrl: scrape.screenshotUrl });
    } catch (err) {
      console.error('[scrape-and-extract] failed to enqueue capture-screenshot task:', safeGenerationErrorDetail(err));
    }
  }

  // Phase 1 ends here. The job stays `running` with phase='author' until Phase
  // 2 picks it up (or the supervisor resumes it) and advances the step.
}

async function writeDraftBundle(input: {
  job: typeof generationJobs.$inferSelect;
  scrape: ScrapeResult;
  brand: ExtractedBrand;
}): Promise<{ bundleId: string; rerunBundleFields?: RerunBundleFields }> {
  const { job, scrape, brand } = input;
  const isUpload = job.sourceType === 'upload';
  // Upload jobs have no real URL — extractDomain would return the image hash,
  // which is meaningless to users. Fall back to the brand name as the slug
  // seed and leave sourceDomain/sourceUrl null on the bundle.
  const domain = isUpload ? '' : extractDomain(job.url);

  let primaryCategoryId: string | null = null;
  if (brand.category) {
    const [cat] = await db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.slug, brand.category))
      .limit(1);
    primaryCategoryId = cat?.id ?? null;
    if (!primaryCategoryId) {
      console.warn(
        '[scrape-and-extract] Gemini returned an unknown category slug; ' +
          'bundle will land uncategorized — check the enum in EXTRACTION_SCHEMA.',
      );
    }
  }

  // Palette = role-bound colors (hex only, up to 6).
  const palette = brand.colors.slice(0, 6).map((c) => c.hex);
  const primary = brand.colors.find((c) => c.name === 'primary')?.hex ?? brand.colors[0]?.hex ?? null;

  const compatibleTools = ['claude', 'cursor', 'lovable', 'figma-make'];
  const description =
    brand.shortDescription.trim() || scrape.description || `${brand.name} — draft bundle.`;

  const placeholderCompanion = `# Draft companion prompt for ${brand.name}

Auto-generated placeholder. The pipeline replaces this with a tuned Sonnet prompt once the
canonical DESIGN.md is written.

Brand: ${brand.name}
Source: ${job.url}
`;

  // Re-run mode: nothing visible changes yet. The new card fields are
  // returned for the phase payload and applied by the author worker together
  // with the new DESIGN.md once it is written, so a re-run that fails leaves
  // the previous version whole (palette, DESIGN.md and companion still match).
  // Editor-managed fields (title, description, license, attribution,
  // featured/curated, primaryCategoryId) are never touched by a re-run.
  if (job.targetBundleId) {
    await db
      .update(bundles)
      // Touch only, so the "abandoned empty draft" rule sees recent activity.
      .set({ updatedAt: new Date() })
      .where(eq(bundles.id, job.targetBundleId));
    return {
      bundleId: job.targetBundleId,
      rerunBundleFields: {
        designStyle: brand.designStyles,
        compatibleTools,
        // Upload re-runs have no page: keep the attribution fields empty.
        sourceUrl: isUpload ? null : scrape.url,
        sourceUrlNormalized: isUpload ? null : job.normalizedUrl,
        sourceDomain: isUpload ? null : domain,
        authorName: brand.name,
        paletteColors: palette,
        brandLogoUrl: scrape.brandLogoUrl,
        brandInitial: brand.name ? brand.name.charAt(0).toUpperCase() : null,
        brandColor: primary,
        ...(brand.business ? { businessProfile: brand.business } : {}),
      },
    };
  }

  // Drafts get an unguessable address; it becomes clean when published.
  const slug = draftSlug(brand.name || domain || 'upload');

  // The draft and its link to this run are written together: if the link
  // failed after the insert, the empty draft would hold this URL with no run
  // pointing at it. The link only applies while this run is still live, so a
  // run cancelled meanwhile leaves no draft behind either.
  let row: { id: string } | undefined;
  try {
    row = await db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(bundles)
        .values({
          slug,
          title: brand.name || domain,
          description,
          type: 'design_md',
          designMd: null,
          companionPrompt: placeholderCompanion,
          companionPromptVersion: 0,
          companionStatus: 'pending',
          primaryCategoryId,
          designStyle: brand.designStyles,
          compatibleTools,
          status: 'personal',
          isCurated: false,
          isFeatured: false,
          createdBy: job.userId,
          // Uploads have no canonical source URL — leave attribution fields null.
          sourceUrl: isUpload ? null : scrape.url,
          sourceUrlNormalized: isUpload ? null : job.normalizedUrl,
          sourceDomain: isUpload ? null : domain,
          authorName: brand.name,
          paletteColors: palette,
          brandLogoUrl: scrape.brandLogoUrl,
          brandInitial: brand.name ? brand.name.charAt(0).toUpperCase() : null,
          brandColor: primary,
          businessProfile: brand.business ?? null,
        })
        .returning({ id: bundles.id });
      if (!inserted) throw new Error('Failed to insert draft bundle');
      // Link the draft to this run straight away (not only on success): while
      // the run is writing, "is a run active?" checks then block a second paid
      // re-run or a delete under it, and if the run dies the empty-draft sweep
      // and the anonymous-owner check can still find the draft.
      const linked = await tx
        .update(generationJobs)
        .set({ resultBundleId: inserted.id, updatedAt: new Date() })
        .where(jobIsLive(job.id))
        .returning({ id: generationJobs.id });
      if (linked.length === 0) throw new RunNotLiveError(job.id);
      return inserted;
    });
  } catch (err) {
    // Backstop for the uq_bundles_source_active guard: a concurrent job won
    // the race and already created an active bundle for this URL. This job
    // must not attach to it: that draft belongs to someone else (or is a
    // separate run of yours), and writing into it would replace their content
    // and status. (Uploads insert a NULL source URL and can't hit the partial
    // index, so this only applies to URL jobs.)
    if (!isUpload && job.normalizedUrl && isUniqueViolation(err, 'uq_bundles_source_active')) {
      console.warn(
        `[scrape-and-extract] duplicate active bundle for ${safeDiagnosticUrl(job.normalizedUrl)}; ` +
          `failing job ${job.id} instead of writing into it`,
      );
      throw new DuplicateActiveBundleError();
    }
    throw err;
  }

  if (!row) throw new Error('Failed to insert draft bundle');
  return { bundleId: row.id };
}

class DuplicateActiveBundleError extends Error {
  constructor() {
    super('Another run created the active bundle for this URL first');
    this.name = 'DuplicateActiveBundleError';
  }
}


interface RecoveredScreenshot {
  frameCount: number;
  shows: string;
  /** Gates cleared on the way, in words. */
  gates: string;
  chosen?: {
    image: ScreenshotImage;
    /** Null for a live capture, which returns the bytes only. */
    url: string | null;
    frame: number;
    measured: ScrapeResult['measured'];
    html: string | null;
    /** The page's text when a gate had hidden the page from the first visit. */
    pageText: string | null;
  };
}

/**
 * Gate 0's second try: a live browser session that clears age checks, popups
 * and enter screens, then one pick by Gemini Flash-Lite. When no session can
 * be opened, one scrape that takes frames over ~15s instead. `chosen` is
 * missing when no frame shows the page; null when the capture or pick failed.
 */
async function recoverScreenshot(jobId: string, url: string): Promise<RecoveredScreenshot | null> {
  const t0 = Date.now();
  try {
    const { capture, shows, chosen } = await takeLiveScreenshot(url);
    perf('extract.screenshot-live', 'ok', Date.now() - t0, { jobId, frames: capture.frames.length, picked: chosen?.frame ?? 0 });
    return {
      frameCount: capture.frames.length,
      shows,
      gates: describeGates(capture.gates),
      ...(chosen
        ? {
            chosen: {
              ...chosen,
              url: null,
              measured: capture.measured,
              html: capture.html,
              pageText: replacedThePage(capture.gates) ? capture.text : null,
            },
          }
        : {}),
    };
  } catch (err) {
    const tookMs = Date.now() - t0;
    perf('extract.screenshot-live', 'err', tookMs, { jobId, error: safeGenerationErrorDetail(err) });
    // Only a quick failure (no session available) leaves time for the scrape.
    if (tookMs > LIVE_FALLBACK_WITHIN_MS) return null;
  }
  return recoverFromFrames(jobId, url);
}

async function recoverFromFrames(jobId: string, url: string): Promise<RecoveredScreenshot | null> {
  const t0 = Date.now();
  try {
    const capture = await captureFrames(url);
    const images = await Promise.all(capture.frames.map((f) => fetchScreenshotImage(f).catch(() => null)));
    const usable = images.flatMap((image, i) => (image ? [{ image, url: capture.frames[i], frame: i + 1 }] : []));
    const pick = await pickScreenshotFrame(
      usable.map((u) => u.image),
      FRAME_PICK_TIMEOUT_MS,
    );
    const chosen = pick.index === null ? undefined : usable[pick.index];
    perf('extract.screenshot-frames', 'ok', Date.now() - t0, { jobId, frames: usable.length, picked: chosen?.frame ?? 0 });
    return {
      frameCount: capture.frames.length,
      shows: pick.shows,
      gates: '',
      ...(chosen ? { chosen: { ...chosen, measured: capture.measured, html: capture.html, pageText: null } } : {}),
    };
  } catch (err) {
    perf('extract.screenshot-frames', 'err', Date.now() - t0, { jobId, error: safeGenerationErrorDetail(err) });
    return null;
  }
}
