/**
 * Background quality loop (runs after author-design-md has finished the job,
 * so the user already has the first version).
 *
 *   evaluate (Jev) → rewrite the failing sections (Gemini) → lint → evaluate …
 *
 * Keeps a rewrite only when it raises the Jev quality score and adds no lint
 * errors (src/lib/quality/refine-loop.ts). Writes the result only if the
 * DESIGN.md is still the one it started from, so a newer re-run or an editor's
 * edit always wins. For auto-publish runs held for review, publishes once the
 * score clears the bar.
 *
 * Best-effort: any failure leaves the first version and its score in place.
 */
import { and, eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { bundles, generationJobs } from '@/lib/db/schema';
import { generateTextFromGemini } from '@/lib/ai/gemini';
import { safeGenerationErrorDetail } from '@/lib/auth/job-access';
import { liveBundleWhere } from '@/lib/generator/bundle-guards';
import { lintDesignMd, renderAccessibilityAdvisory, renderLintSummary } from '@/lib/generator/lint-design-md';
import { AUTO_PUBLISH_MIN_QUALITY } from '@/lib/generator/owner-actions';
import { parseAuthorPhasePayload, type AuthorPhasePayload } from '@/lib/generator/phase-payload';
import { revalidateBundlePages } from '@/lib/generator/revalidate-bundle';
import { publishedSlug } from '@/lib/generator/slug';
import { perf } from '@/lib/generator/perf-log';
import { evaluateDesignMd, sectionScores } from '@/lib/quality/evaluate-design-md';
import { refineDesignMd } from '@/lib/quality/refine-loop';
import { describeScreenshotCheck } from '@/lib/quality/screenshot-ready';
import { applyRepair, buildRepairPrompt, parseRepairOutput, REPAIR_SYSTEM_PROMPT } from '@/lib/quality/repair-design-md';
import { brandFacts, jevClientFromEnv, renderQualitySummary } from '@/lib/quality/server';
import type { ExtractedBrand } from '@/lib/ai/gemini';
import type { TokenChange } from '@/lib/quality/verify-tokens';
import type { AuthorFacts } from '@/lib/generator/measure-analysis';

const TAG = 'refine-design-md';
/** Stop starting rewrite rounds this long after start (watchdog fires at 290s). */
const LOOP_DEADLINE_MS = 240_000;
/** Time one round needs: Gemini rewrite + lint + Jev re-score. */
const ROUND_BUDGET_MS = 100_000;
const REWRITE_TIMEOUT_MS = 90_000;

export interface RefineDesignMdPayload {
  jobId: string;
  bundleId: string;
  /** Auto-publish run held for review: publish if the score clears the bar. */
  publishIfPasses: boolean;
}

export async function runRefineDesignMd(payload: RefineDesignMdPayload): Promise<void> {
  const startedAt = Date.now();
  const jev = jevClientFromEnv();
  if (!jev) return;

  const [bundle] = await db
    .select({ designMd: bundles.designMd, status: bundles.status, slug: bundles.slug })
    .from(bundles)
    .where(liveBundleWhere(payload.bundleId))
    .limit(1);
  if (!bundle?.designMd) return;
  const original = bundle.designMd;

  // Brand facts ground the rewrite (audience, job, component usage). The job
  // keeps a slim payload after it completes; a missing one just means fewer facts.
  const [job] = await db
    .select({ phasePayload: generationJobs.phasePayload, userId: generationJobs.userId })
    .from(generationJobs)
    .where(eq(generationJobs.id, payload.jobId))
    .limit(1);
  let brand: ExtractedBrand | null = null;
  let tokenChanges: TokenChange[] | undefined;
  let measured: AuthorFacts | null = null;
  let screenshotCheck: AuthorPhasePayload['screenshotCheck'];
  try {
    const hydrated = parseAuthorPhasePayload(job?.phasePayload);
    brand = hydrated.brand;
    tokenChanges = hydrated.tokenCheck?.changes;
    screenshotCheck = hydrated.screenshotCheck;
    measured = hydrated.measuredFacts ?? null;
  } catch {
    brand = null;
  }
  const facts = brandFacts(brand, measured);

  const result = await refineDesignMd(
    original,
    {
      evaluate: (md) => evaluateDesignMd(md, jev),
      lintErrors: async (md) => (await lintDesignMd(md)).counts.errors,
      repair: async (md, plan) => {
        const { content } = await generateTextFromGemini({
          systemPrompt: REPAIR_SYSTEM_PROMPT,
          userPrompt: buildRepairPrompt(md, plan, facts),
          timeoutMs: REWRITE_TIMEOUT_MS,
          maxOutputTokens: 8192,
          temperature: 0.3,
        });
        return applyRepair(md, plan, parseRepairOutput(content));
      },
    },
    { deadlineMs: startedAt + LOOP_DEADLINE_MS, roundBudgetMs: ROUND_BUDGET_MS },
  );

  const lint = await lintDesignMd(result.md);
  const sections = sectionScores(result.report);
  const canPublish =
    payload.publishIfPasses &&
    screenshotCheck?.ready !== false &&
    bundle.status === 'pending_review' &&
    lint.counts.errors === 0 &&
    result.report.score >= AUTO_PUBLISH_MIN_QUALITY;
  const publicSlug = canPublish ? await publishedSlug(bundle.slug) : null;

  const updated = await db
    .update(bundles)
    .set({
      ...(result.changed ? { designMd: result.md, accessibilityNotes: renderAccessibilityAdvisory(lint) } : {}),
      coverageScore: result.report.score,
      ...(sections.colors !== undefined ? { coverageColors: sections.colors } : {}),
      ...(sections.typography !== undefined ? { coverageTypography: sections.typography } : {}),
      ...(sections.layout !== undefined ? { coverageLayout: sections.layout } : {}),
      ...(sections.elevation !== undefined ? { coverageElevation: sections.elevation } : {}),
      ...(sections.shapes !== undefined ? { coverageShapes: sections.shapes } : {}),
      ...(sections.components !== undefined ? { coverageComponents: sections.components } : {}),
      ...(sections.dosDonts !== undefined ? { coverageDosDonts: sections.dosDonts } : {}),
      reviewNotes: `${screenshotCheck ? `${describeScreenshotCheck(screenshotCheck)}\n\n` : ''}${renderLintSummary(lint)}\n\n${renderQualitySummary({
        report: result.report,
        initialScore: result.initialScore,
        rounds: result.rounds,
        stoppedBecause: result.stoppedBecause,
        tokenChanges,
      })}`,
      ...(canPublish
        ? {
            ...(publicSlug ? { slug: publicSlug } : {}),
            status: 'published' as const,
            publishedAt: new Date(),
            reviewedAt: new Date(),
            reviewedBy: job?.userId ?? null,
            isCurated: true,
          }
        : {}),
      updatedAt: new Date(),
    })
    // Only if nobody replaced this DESIGN.md meanwhile (re-run, editor edit).
    .where(and(liveBundleWhere(payload.bundleId), eq(bundles.designMd, original)))
    .returning({ id: bundles.id });

  perf(`worker.${TAG}`, updated.length > 0 ? 'done' : 'skip', Date.now() - startedAt, {
    jobId: payload.jobId,
    from: result.initialScore,
    to: result.report.score,
    rounds: result.rounds.length,
    published: canPublish,
  });
  if (updated.length === 0) {
    console.info(`[${TAG}] bundle ${payload.bundleId} changed while refining; result discarded`);
    return;
  }
  if (result.changed || canPublish) await revalidateBundlePages(payload.bundleId);
}

/** Never throws: the first version stands if the loop fails. */
export async function runRefineDesignMdSafely(payload: RefineDesignMdPayload): Promise<void> {
  try {
    await runRefineDesignMd(payload);
  } catch (err) {
    console.error(`[${TAG}] job ${payload.jobId} failed; first version kept:`, safeGenerationErrorDetail(err));
  }
}
