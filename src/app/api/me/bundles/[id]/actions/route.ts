/**
 * POST /api/me/bundles/[id]/actions
 *
 * Owner-only controls for a design skill the signed-in user generated.
 * Body: { action: 'delete' | 'unpublish' | 'regenerate' | 'submit' | 'withdraw' }
 *
 *   - delete: archives it. It leaves the library and the owner's list, and the
 *     website can be generated again.
 *   - unpublish: takes a published design skill out of the library; it stays
 *     as the owner's private draft, at a new unguessable address.
 *   - submit: sends a private draft to the editors' review queue, if it
 *     clears the quality bar (checkSubmitQuality). Nothing is submitted
 *     without the owner asking.
 *   - withdraw: takes a draft out of the review queue, back to private.
 *   - regenerate: re-runs the pipeline on the same source URL and updates the
 *     draft in place (same address). Only for drafts made from a URL, and
 *     counted against the owner's hourly generation limit.
 */
import { revalidatePath } from 'next/cache';
import { NextResponse, type NextRequest } from 'next/server';
import { and, eq, inArray, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db/client';
import { bundles, generationJobs } from '@/lib/db/schema';
import { requireAuth } from '@/lib/auth/session';
import { enqueueTask } from '@/lib/queue';
import { rateLimitGenerate, refundSignedInRun, releaseDailyRun } from '@/lib/rate-limit';
import { startErrorMessage } from '@/lib/generator/start-errors';
import { invalidateSearchIndex } from '@/lib/search';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';
import { checkOwnerAction, checkSubmitQuality } from '@/lib/generator/owner-actions';
import { draftSlug } from '@/lib/generator/slug';
import { activeRunForBundle } from '@/lib/generator/active-run';
import { RUN_LEASE_MS } from '@/lib/generator/run-timing';
import { UUID_RE } from '@/lib/security/uuid';

export const runtime = 'nodejs';

interface RouteContext {
  params: Promise<{ id: string }>;
}

const Body = z.object({ action: z.enum(['delete', 'unpublish', 'regenerate', 'submit', 'withdraw']) });


export async function POST(req: NextRequest, ctx: RouteContext) {
  try {
    return await handleAction(req, ctx);
  } catch (err) {
    if (err instanceof Response) return err;
    console.error('[me/bundles actions] failed:', safeDiagnosticErrorDetail(err));
    return NextResponse.json(
      { error: 'action_failed', message: 'UIUXskills is having a problem on our side. Try again in a minute.' },
      { status: 500 },
    );
  }
}

async function handleAction(req: NextRequest, ctx: RouteContext): Promise<Response> {
  let user;
  try {
    user = await requireAuth();
  } catch (res) {
    if (res instanceof Response) return res;
    throw res;
  }

  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: 'not_found', message: 'Design skill not found.' }, { status: 404 });
  }
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: 'invalid_request', message: 'Unknown action.' }, { status: 400 });
  }
  const { action } = parsed.data;

  const [bundle] = await db
    .select({
      id: bundles.id,
      slug: bundles.slug,
      status: bundles.status,
      sourceUrl: bundles.sourceUrl,
      sourceUrlNormalized: bundles.sourceUrlNormalized,
      coverageScore: bundles.coverageScore,
      reviewNotes: bundles.reviewNotes,
      hasDesignMd: sql<boolean>`${bundles.designMd} IS NOT NULL`,
    })
    .from(bundles)
    .where(and(eq(bundles.id, id), eq(bundles.createdBy, user.id)))
    .limit(1);
  if (!bundle) {
    return NextResponse.json({ error: 'not_found', message: 'Design skill not found.' }, { status: 404 });
  }

  const canRegenerate = Boolean(bundle.sourceUrl && !bundle.sourceUrl.startsWith('upload://'));
  const check = checkOwnerAction(action, bundle.status, canRegenerate);
  if (!check.ok) {
    return NextResponse.json({ error: 'not_allowed', message: check.message }, { status: check.httpStatus });
  }

  // A run still writing this design skill (its first run or a re-run) blocks
  // anything that would clash with it: a second paid run, deleting it under
  // the run, or submitting a half-written version.
  if (action === 'regenerate' || action === 'delete' || action === 'submit') {
    const live = await activeRunForBundle(bundle.id);
    if (live) {
      const message = live.isFirstRun
        ? 'This design skill is still being written. Try again once it has finished.'
        : action === 'regenerate'
          ? 'This design skill is already being re-run. Check back in a few minutes.'
          : 'A re-run is still updating this design skill. Try again once it finishes.';
      return NextResponse.json({ error: 'in_progress', message }, { status: 409 });
    }
  }

  const ownedThisStatus = and(
    eq(bundles.id, bundle.id),
    eq(bundles.createdBy, user.id),
    eq(bundles.status, bundle.status),
  );

  if (action === 'submit' || action === 'withdraw') {
    if (action === 'submit') {
      const quality = checkSubmitQuality(bundle);
      if (!quality.ok) {
        return NextResponse.json(
          { error: 'below_quality_bar', message: quality.reasons.join(' '), reasons: quality.reasons },
          { status: 409 },
        );
      }
    }
    const updated = await db
      .update(bundles)
      .set(
        action === 'submit'
          ? { status: 'pending_review', submittedAt: new Date(), updatedAt: new Date() }
          : { status: 'personal', submittedAt: null, updatedAt: new Date() },
      )
      .where(ownedThisStatus)
      .returning({ id: bundles.id });
    if (updated.length === 0) {
      return NextResponse.json(
        { error: 'conflict', message: 'This design skill just changed. Refresh and try again.' },
        { status: 409 },
      );
    }
    revalidatePath(`/library/${bundle.slug}`);
    return NextResponse.json({ ok: true, action });
  }

  if (action === 'delete' || action === 'unpublish') {
    const updated = await db
      .update(bundles)
      .set(
        action === 'delete'
          ? { status: 'archived', updatedAt: new Date() }
          : // publishedAt is kept: it marks a draft that was published once,
            // which is never released to other people (existing-bundle.ts).
            // It gets an unguessable draft address again: the old public one
            // stops working, so it is really private.
            { status: 'personal', slug: draftSlug(bundle.slug), updatedAt: new Date() },
      )
      .where(ownedThisStatus)
      .returning({ id: bundles.id, slug: bundles.slug });
    if (updated.length === 0) {
      return NextResponse.json(
        { error: 'conflict', message: 'This design skill just changed. Refresh and try again.' },
        { status: 409 },
      );
    }
    const updatedSlug = updated[0].slug;
    invalidateSearchIndex();
    revalidatePath(`/library/${bundle.slug}`);
    revalidatePath(`/library/${bundle.slug}/raw`);
    revalidatePath('/library');
    return NextResponse.json({ ok: true, action, slug: updatedSlug });
  }

  // regenerate. A run silent past the lease is dead (activeRunForBundle
  // ignored it above): mark it failed so it can never write over the new one.
  await db
    .update(generationJobs)
    .set({
      status: 'failed',
      errorStep: 'watchdog-superseded',
      errorMessage: 'Superseded by owner re-run: no progress within the run lease.',
      updatedAt: new Date(),
    })
    .where(
      and(
        or(eq(generationJobs.targetBundleId, bundle.id), eq(generationJobs.resultBundleId, bundle.id)),
        inArray(generationJobs.status, ['queued', 'running']),
        lte(generationJobs.updatedAt, new Date(Date.now() - RUN_LEASE_MS)),
      ),
    );

  // Only spend the owner's hourly quota once a run is really going to start.
  const rl = await rateLimitGenerate({ req, userId: user.id, isEditor: user.isEditor, anonToken: null });
  if (!rl.ok && rl.closed) {
    const error = rl.closed === 'paused' ? 'generation_paused' : 'daily_limit_reached';
    return NextResponse.json({ error, message: startErrorMessage(503, error) }, { status: 503 });
  }
  if (!rl.ok) {
    return rl.unavailable
      ? NextResponse.json(
          { error: 'rate_limit_unavailable', message: 'UIUXskills is having a problem on our side. Try again in a minute.' },
          { status: 503 },
        )
      : NextResponse.json(
          {
            error: 'rate_limited',
            message: `You've hit the generation limit (${rl.limit} per hour). Try again in about ${Math.max(1, Math.ceil(rl.retryAfter / 60))} min.`,
          },
          { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
        );
  }

  // If the run can't be saved or queued, the hourly run counted above is
  // given back: nothing started, so it shouldn't cost the owner anything.
  const giveBackRun = async () => {
    if (rl.signedInRunCounted) {
      await refundSignedInRun(user.id).catch((err) =>
        console.error('[me/bundles actions] could not refund hourly run:', safeDiagnosticErrorDetail(err)),
      );
    }
    if (rl.dailyRunCounted) {
      await releaseDailyRun().catch((err) =>
        console.error('[me/bundles actions] could not release daily count:', safeDiagnosticErrorDetail(err)),
      );
    }
  };

  let job: { id: string } | undefined;
  try {
    [job] = await db
      .insert(generationJobs)
      .values({
        url: bundle.sourceUrl!,
        normalizedUrl: bundle.sourceUrlNormalized,
        sourceType: 'url',
        status: 'queued',
        currentStep: 'queued',
        userId: user.id,
        targetBundleId: bundle.id,
        // Re-runs keep the draft's status; they never publish.
        autoPublish: false,
      })
      .returning({ id: generationJobs.id });
  } catch (err) {
    await giveBackRun();
    throw err;
  }
  if (!job) {
    await giveBackRun();
    return NextResponse.json(
      { error: 'database_unavailable', message: 'UIUXskills is having a problem on our side. Try again in a minute.' },
      { status: 503 },
    );
  }
  try {
    await enqueueTask('scrape-and-extract', { jobId: job.id });
  } catch (err) {
    console.error('[me/bundles actions] enqueue failed:', safeDiagnosticErrorDetail(err));
    // Otherwise this never-started run would block Submit and Re-run.
    await db
      .update(generationJobs)
      .set({ status: 'failed', errorStep: 'enqueueing', errorMessage: 'Could not queue the run', updatedAt: new Date() })
      .where(eq(generationJobs.id, job.id))
      .catch(() => {});
    await giveBackRun();
    return NextResponse.json(
      { error: 'queue_unavailable', message: 'UIUXskills is having a problem on our side. Try again in a minute.' },
      { status: 503 },
    );
  }
  return NextResponse.json({ ok: true, action, jobId: job.id });
}
