/**
 * POST /api/generate
 *
 * Kick off a new generator job. Requires an authenticated user. Accepts
 * either a URL (JSON body) or an uploaded image (multipart form).
 *
 * URL mode (Content-Type: application/json):
 *   Body: { url: string }
 *
 * Upload mode (Content-Type: multipart/form-data):
 *   image:      File (image/png|image/jpeg|image/webp, max 4 MB)
 *   brandName:  string (1..120 chars)
 *
 * Response: 202 { jobId, status, currentStep }
 *
 * Behaviour:
 *   - URL mode normalises the URL, returns 409 if a published bundle already
 *     exists for it, or reuses an in-flight job for the same user/url.
 *   - Upload mode hashes the image bytes (sha-256) and dedupes against any
 *     in-flight upload job for the same user/hash. The image bytes are
 *     stored on the job row as base64 so the worker can read them.
 */
import { createHash } from 'node:crypto';
import { NextResponse, after, type NextRequest } from 'next/server';
import { and, desc, eq, gt, inArray, isNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db/client';
import { bundles, generationJobs } from '@/lib/db/schema';
import { getCurrentUser } from '@/lib/auth/session';
import { recordRefusal } from '@/lib/db/queries/abuse-signals';
import { getOrCreateAnonToken, attachAnonToken } from '@/lib/auth/anon-token';
import { safeGenerationErrorDetail } from '@/lib/auth/job-access';
import { normalizeUrl } from '@/lib/generator/url';
import {
  ABANDONED_DRAFT_AGE_MS,
  STALE_DRAFT_AGE_MS,
  decideExistingBundle,
  existingBundleBody,
  type ExistingBundleFacts,
  type ExistingBundleReason,
} from '@/lib/generator/existing-bundle';
import { enqueueTask } from '@/lib/queue';
import { RUN_LEASE_MS } from '@/lib/generator/run-timing';
import {
  linkFreeGenerationToJob,
  rateLimitGenerate,
  hourlyLimitMessage,
  refundSignedInRun,
  releaseDailyRun,
  releaseFreeGeneration,
} from '@/lib/rate-limit';
import { settleQuota, type SettleDeps } from '@/lib/rate-limit/settle';
import { activeRunForBundle } from '@/lib/generator/active-run';
import { failUnqueuedJob } from '@/lib/generator/job-steps';
import {
  isMultipartFormData,
  MAX_GENERATE_MULTIPART_BYTES,
  requestExceedsContentLength,
} from '@/lib/security/request-body';
import {
  ALLOWED_UPLOAD_IMAGE_MIME_TYPES,
  readValidatedImageUpload,
} from '@/lib/security/image-upload';

export const runtime = 'nodejs';

const UrlBodySchema = z.object({
  url: z.string().url(),
});

const BRAND_NAME_MAX = 120;

// What the "already running" checks hand back. Never the full row: an upload
// job carries the multi-MB image.
const INFLIGHT_COLUMNS = {
  id: generationJobs.id,
  status: generationJobs.status,
  currentStep: generationJobs.currentStep,
};

export async function POST(req: NextRequest) {
  const contentType = req.headers.get('content-type') ?? '';
  // Reject declared oversized payloads before auth, rate-limit, or multipart
  // parsing. The envelope is below Vercel's 4.5 MiB request limit. Chunked
  // requests have no Content-Length; platform limits and File.size below are
  // defense-in-depth for those requests.
  if (isMultipartFormData(contentType) && requestExceedsContentLength(req, MAX_GENERATE_MULTIPART_BYTES)) {
    return NextResponse.json({ error: 'payload_too_large' }, { status: 413 });
  }

  // Set when this request claimed the anonymous free run (rateLimitGate):
  // it is then linked to the new job, or given back if no job was created.
  let freeRunClaimed = false;
  // Set when the gate counted a signed-in user's hourly run: given back if
  // no job ends up started (the save or the queue failed).
  let countedRunFor: string | null = null;
  // Set when the gate counted this run against the site-wide daily cap.
  let dailyRunCounted = false;
  try {
    // Sign-in is optional now. Signed-in users still get attribution
    // (created_by = user.id); anonymous gets null.
    const user = await getCurrentUser();
    const userId = user?.id ?? null;
    const isEditor = user?.isEditor ?? false;

    // Resolve the anon cookie first so a newly issued ownership token can be
    // attached to every response. Anonymous generation limits are keyed by IP;
    // the cookie authorizes later polling of the job it creates.
    const { token: anonToken, isNew } = await getOrCreateAnonToken(userId);

    // Rate-limit gate. Editors are unmetered; signed-in get SIGNED_IN_RUNS_PER_HOUR by userId;
    // anonymous get a single free generation per visitor. The handlers call it
    // only once a new run is really about to start, after input checks, the
    // "already exists" check and in-flight reuse, so a refusal never spends
    // quota and someone at their limit still gets a link to an existing result.
    const rateLimitGate: RateLimitGate = async () => {
      const rl = await rateLimitGenerate({ req, userId, isEditor, anonToken });
      if (rl.freeRunClaimed) freeRunClaimed = true;
      if (rl.signedInRunCounted && userId) countedRunFor = userId;
      if (rl.dailyRunCounted) dailyRunCounted = true;
      if (rl.ok) return null;
      if (rl.closed) {
        const closed = rl.closed;
        after(() => recordRefusal({ signal: closed === 'paused' ? 'paused' : 'daily_limit', userId, tier: rl.tier }));
        return NextResponse.json(
          { error: rl.closed === 'paused' ? 'generation_paused' : 'daily_limit_reached' },
          { status: 503 },
        );
      }
      if (rl.unavailable) return NextResponse.json({ error: 'rate_limit_unavailable' }, { status: 503 });
      const reason = rateLimitReason(rl, userId);
      after(() => recordRefusal({ signal: 'rate_limited', userId, tier: rl.tier, reason }));
      return NextResponse.json(
        {
          error: 'rate_limited',
          reason,
          message: rateLimitMessage(rl, userId),
          retryAfter: rl.retryAfter,
          limit: rl.limit,
          remaining: rl.remaining,
          tier: rl.tier,
        },
        {
          status: 429,
          headers: {
            'Retry-After': String(rl.retryAfter),
            'X-RateLimit-Limit': String(rl.limit),
            'X-RateLimit-Remaining': String(rl.remaining),
          },
        },
      );
    };

    const res = isMultipartFormData(contentType)
      ? await handleUpload(req, userId, anonToken, rateLimitGate)
      : await handleUrl(req, userId, anonToken, rateLimitGate);

    // Keep the quota for a run that started; give it back otherwise.
    const created =
      res.status === 202 && (freeRunClaimed || countedRunFor || dailyRunCounted)
        ? ((await res.clone().json().catch(() => null)) as { jobId?: unknown } | null)
        : null;
    await settleQuota(
      { freeRunClaimed, countedRunFor, dailyRunCounted },
      typeof created?.jobId === 'string' ? created.jobId : null,
      quotaDeps(req),
    );
    freeRunClaimed = false; // settled: the catch below must not settle twice
    countedRunFor = null;
    dailyRunCounted = false;

    if (isNew && anonToken) attachAnonToken(res, anonToken);
    return res;
  } catch (err) {
    console.error('[/api/generate] unhandled error:', safeGenerationErrorDetail(err));
    await settleQuota({ freeRunClaimed, countedRunFor, dailyRunCounted }, null, quotaDeps(req));
    return NextResponse.json({ error: 'generation_failed' }, { status: 500 });
  }
}

type RateLimitGate = () => Promise<NextResponse | null>;

function quotaDeps(req: NextRequest): SettleDeps {
  return {
    linkFreeRun: (jobId) => linkFreeGenerationToJob(req, jobId),
    releaseFreeRun: () => releaseFreeGeneration(req),
    refundSignedInRun,
    releaseDailyRun,
    onError: (what, err) => console.error(`[/api/generate] ${what} failed:`, safeGenerationErrorDetail(err)),
  };
}

async function handleUrl(
  req: NextRequest,
  userId: string | null,
  anonToken: string | null,
  rateLimitGate: RateLimitGate,
) {
  let body: z.infer<typeof UrlBodySchema>;
  try {
    body = UrlBodySchema.parse(await req.json());
  } catch {
    return NextResponse.json({ error: 'invalid_request' }, { status: 400 });
  }

  let normalized: string;
  try {
    normalized = normalizeUrl(body.url);
  } catch {
    return NextResponse.json({ error: 'invalid_request' }, { status: 400 });
  }

  // This visitor already has a run going for this website (signed in: by
  // account; anonymous: by the browser token)? Hand that run back so the page
  // resumes watching it, instead of linking to its half-written draft or
  // starting a second one. Skip runs silent past the run lease (7 min):
  // they are dead and the supervisor reaps them.
  const viewerJobs = userId
    ? eq(generationJobs.userId, userId)
    : anonToken
      ? eq(generationJobs.anonToken, anonToken)
      : null;
  if (viewerJobs) {
    try {
      // Lease filtered in SQL, newest first: a dead row can never hide a
      // live one. Only the columns the answer needs (not the uploaded image).
      const [inflight] = await db
        .select(INFLIGHT_COLUMNS)
        .from(generationJobs)
        .where(
          and(
            viewerJobs,
            eq(generationJobs.normalizedUrl, normalized),
            isNull(generationJobs.targetBundleId),
            inArray(generationJobs.status, ['queued', 'running']),
            gt(generationJobs.updatedAt, new Date(Date.now() - RUN_LEASE_MS)),
          ),
        )
        .orderBy(desc(generationJobs.updatedAt))
        .limit(1);
      if (inflight) {
        return NextResponse.json(
          { jobId: inflight.id, status: inflight.status, currentStep: inflight.currentStep ?? null },
          { status: 202 },
        );
      }
    } catch (err) {
      console.error('[/api/generate] inflight job lookup failed:', safeGenerationErrorDetail(err));
      return NextResponse.json({ error: 'database_unavailable' }, { status: 503 });
    }
  }

  // Existing active bundle for this URL? Matches the scope of the
  // uq_bundles_source_active index so we return a clean 409 instead of
  // letting a duplicate hit the DB and surface as a 500. We block on any
  // active status — not just 'published' — because the index forbids a
  // second active bundle regardless of who owns it or whether it's live yet.
  let existing: ExistingBundle | undefined;
  try {
    [existing] = await db
      .select({
        id: bundles.id,
        slug: bundles.slug,
        status: bundles.status,
        createdBy: bundles.createdBy,
        hasDesignMd: sql<boolean>`${bundles.designMd} IS NOT NULL`,
        createdAt: bundles.createdAt,
        updatedAt: bundles.updatedAt,
        publishedAt: bundles.publishedAt,
      })
      .from(bundles)
      .where(
        and(
          eq(bundles.sourceUrlNormalized, normalized),
          inArray(bundles.status, ['personal', 'pending_review', 'published', 'flagged']),
        ),
      )
      .limit(1);
  } catch (err) {
    console.error('[/api/generate] bundles lookup failed:', safeGenerationErrorDetail(err));
    return NextResponse.json({ error: 'database_unavailable' }, { status: 503 });
  }
  // An empty draft left by a failed run, or someone else's private draft that
  // nobody has touched for a week, is archived so the website isn't blocked
  // for everyone forever. Anything else is refused with a reason.
  if (existing) {
    // Drafts made without an account have no owner on the bundle; the browser
    // token on the job that produced it tells us it was this visitor.
    const viewerOwns = !userId && anonToken ? await anonViewerMadeBundle(existing.id, anonToken) : false;
    const decision = decideExistingBundle(existing, userId, Date.now(), viewerOwns);
    // The viewer's own draft with no DESIGN.md yet: if a run (a re-run, say)
    // is still writing it, hand that run back so the page keeps watching it
    // instead of linking to an empty draft.
    let ownEmptyDraftFreed = false;
    if (decision.kind === 'block' && decision.reason === 'yours' && !existing.hasDesignMd) {
      const running = await activeRunForBundle(existing.id).catch(() => undefined);
      if (running) {
        return NextResponse.json(
          { jobId: running.id, status: running.status, currentStep: running.currentStep ?? null },
          { status: 202 },
        );
      }
      // Their own draft, still empty, and nothing is writing it: the run that
      // made it died. Clear it so "try again" works right away.
      if (running === null) ownEmptyDraftFreed = await archiveFreedDraft(existing, 'own_empty');
    }
    if (!ownEmptyDraftFreed && (decision.kind === 'block' || !(await archiveFreedDraft(existing, decision.why)))) {
      return existingBundleResponse(
        existing,
        decision.kind === 'block' ? decision.reason : decision.why === 'abandoned' ? 'in_progress' : 'draft_held',
      );
    }
    existing = undefined;
  }

  const limited = await rateLimitGate();
  if (limited) return limited;

  let job: { id: string } | undefined;
  try {
    [job] = await db
      .insert(generationJobs)
      .values({
        url: body.url,
        normalizedUrl: normalized,
        status: 'queued',
        currentStep: 'queued',
        userId,
        sourceType: 'url',
        anonToken: userId ? null : anonToken,
        // Never publish straight from a generation, even for editors: the
        // editor checks the captured screenshot and confirms with the
        // Publish button on the result page.
        autoPublish: false,
      })
      .returning({ id: generationJobs.id });
  } catch (err) {
    console.error('[/api/generate] job insert failed:', safeGenerationErrorDetail(err));
    return NextResponse.json({ error: 'database_unavailable' }, { status: 503 });
  }

  if (!job) {
    return NextResponse.json({ error: 'database_unavailable' }, { status: 503 });
  }

  try {
    await enqueueTask('scrape-and-extract', { jobId: job.id });
  } catch (err) {
    console.error('[/api/generate] enqueueTask failed:', safeGenerationErrorDetail(err));
    await failUnqueuedJob('/api/generate', job.id);
    return NextResponse.json({ error: 'queue_unavailable' }, { status: 503 });
  }

  return NextResponse.json(
    { jobId: job.id, status: 'queued', currentStep: 'queued' },
    { status: 202 },
  );
}

async function handleUpload(
  req: NextRequest,
  userId: string | null,
  anonToken: string | null,
  rateLimitGate: RateLimitGate,
) {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: 'invalid_upload' }, { status: 400 });
  }

  const file = form.get('image');
  const brandNameRaw = form.get('brandName');

  if (!(file instanceof File)) {
    return NextResponse.json({ error: 'image_required' }, { status: 400 });
  }
  if (typeof brandNameRaw !== 'string' || !brandNameRaw.trim()) {
    return NextResponse.json({ error: 'brand_name_required' }, { status: 400 });
  }
  const brandName = brandNameRaw.trim().slice(0, BRAND_NAME_MAX);

  if (!ALLOWED_UPLOAD_IMAGE_MIME_TYPES.has(file.type)) {
    return NextResponse.json({ error: 'unsupported_image_type' }, { status: 400 });
  }
  const upload = await readValidatedImageUpload(file);
  if (!upload.ok && upload.error === 'image_too_large') {
    return NextResponse.json({ error: 'image_too_large' }, { status: 400 });
  }
  if (!upload.ok) {
    return NextResponse.json({ error: 'invalid_image' }, { status: 400 });
  }
  const buf = upload.input;
  const hash = createHash('sha256').update(buf).digest('hex');
  const base64 = buf.toString('base64');
  const sourceKey = `upload://${hash}`;

  // Dedupe in-flight upload jobs by user+hash (signed-in users only).
  if (userId) {
    try {
      const [inflight] = await db
        .select(INFLIGHT_COLUMNS)
        .from(generationJobs)
        .where(
          and(
            eq(generationJobs.userId, userId),
            eq(generationJobs.imageHash, hash),
            inArray(generationJobs.status, ['queued', 'running']),
            // A run silent past the lease is dead: don't hand it back.
            gt(generationJobs.updatedAt, new Date(Date.now() - RUN_LEASE_MS)),
          ),
        )
        .orderBy(desc(generationJobs.updatedAt))
        .limit(1);
      if (inflight) {
        return NextResponse.json(
          { jobId: inflight.id, status: inflight.status, currentStep: inflight.currentStep ?? null },
          { status: 202 },
        );
      }
    } catch (err) {
      console.error('[/api/generate] upload inflight job lookup failed:', safeGenerationErrorDetail(err));
      return NextResponse.json({ error: 'database_unavailable' }, { status: 503 });
    }
  }

  const limited = await rateLimitGate();
  if (limited) return limited;

  let job: { id: string } | undefined;
  try {
    [job] = await db
      .insert(generationJobs)
      .values({
        url: sourceKey,
        normalizedUrl: null,
        status: 'queued',
        currentStep: 'queued',
        userId,
        sourceType: 'upload',
        imageData: base64,
        imageMimeType: file.type,
        imageHash: hash,
        brandName,
        anonToken: userId ? null : anonToken,
        // Never publish straight from a generation, even for editors: the
        // editor checks the captured screenshot and confirms with the
        // Publish button on the result page.
        autoPublish: false,
      })
      .returning({ id: generationJobs.id });
  } catch (err) {
    console.error('[/api/generate] upload job insert failed:', safeGenerationErrorDetail(err));
    return NextResponse.json({ error: 'database_unavailable' }, { status: 503 });
  }

  if (!job) {
    return NextResponse.json({ error: 'database_unavailable' }, { status: 503 });
  }

  try {
    await enqueueTask('scrape-and-extract', { jobId: job.id });
  } catch (err) {
    console.error('[/api/generate] upload enqueueTask failed:', safeGenerationErrorDetail(err));
    await failUnqueuedJob('/api/generate', job.id);
    return NextResponse.json({ error: 'queue_unavailable' }, { status: 503 });
  }
  return NextResponse.json(
    { jobId: job.id, status: 'queued', currentStep: 'queued' },
    { status: 202 },
  );
}


type ExistingBundle = ExistingBundleFacts & { id: string; slug: string };

async function anonViewerMadeBundle(bundleId: string, anonToken: string): Promise<boolean> {
  try {
    const [made] = await db
      .select({ id: generationJobs.id })
      .from(generationJobs)
      .where(and(eq(generationJobs.resultBundleId, bundleId), eq(generationJobs.anonToken, anonToken)))
      .limit(1);
    return Boolean(made);
  } catch (err) {
    console.error('[/api/generate] anonymous ownership lookup failed:', safeGenerationErrorDetail(err));
    return false;
  }
}

// Archives a draft that decideExistingBundle freed. The WHERE repeats the
// conditions so a draft that changed in the meantime is left alone.
async function archiveFreedDraft(
  existing: ExistingBundle,
  why: 'abandoned' | 'stale_draft' | 'own_empty',
): Promise<boolean> {
  const conditions =
    why === 'own_empty'
      ? isNull(bundles.designMd)
      : why === 'abandoned'
      ? and(
          isNull(bundles.designMd),
          lt(bundles.createdAt, new Date(Date.now() - ABANDONED_DRAFT_AGE_MS)),
          lt(bundles.updatedAt, new Date(Date.now() - ABANDONED_DRAFT_AGE_MS)),
        )
      : and(
          isNull(bundles.createdBy),
          isNull(bundles.publishedAt),
          lt(bundles.updatedAt, new Date(Date.now() - STALE_DRAFT_AGE_MS)),
        );
  try {
    const archived = await db
      .update(bundles)
      .set({ status: 'archived', updatedAt: new Date() })
      .where(and(eq(bundles.id, existing.id), eq(bundles.status, 'personal'), conditions))
      .returning({ id: bundles.id });
    return archived.length > 0;
  } catch (err) {
    console.error('[/api/generate] archiving freed draft failed:', safeGenerationErrorDetail(err));
    return false;
  }
}

// 409 bodies carry a `reason` the client turns into plain copy. The slug is
// only exposed when the caller may open the bundle: it is published, or it
// is the caller's own draft.

function existingBundleResponse(existing: ExistingBundle, reason: ExistingBundleReason) {
  return NextResponse.json(existingBundleBody(reason, existing.slug), { status: 409 });
}

type RateLimitReason = 'user_hourly' | 'network_hourly' | 'free_used';

// Anonymous visitors can be stopped by two different gates: the one free run
// per visitor, or the hourly ceiling shared by everyone on the same network
// (an office or school can hit that before this person has tried once).
function rateLimitReason(
  rl: { limit: number; tier: string },
  userId: string | null,
): RateLimitReason {
  if (userId) return 'user_hourly';
  return rl.limit === 1 ? 'free_used' : 'network_hourly';
}

function rateLimitMessage(
  rl: { limit: number; tier: string; retryAfter: number },
  userId: string | null,
): string {
  const minutes = Math.max(1, Math.ceil(rl.retryAfter / 60));
  switch (rateLimitReason(rl, userId)) {
    case 'user_hourly':
      return hourlyLimitMessage(rl.limit, rl.retryAfter);
    case 'network_hourly':
      return `Too many design skills have been generated from your network in the last hour. Sign in, or try again in about ${minutes} min.`;
    case 'free_used':
      return "You've used your free generation. Sign in to generate more.";
  }
}
