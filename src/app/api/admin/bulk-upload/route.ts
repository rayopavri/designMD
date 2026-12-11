/**
 * POST /api/admin/bulk-upload
 *
 * Editor-only. Accepts a list of URLs, creates all generation jobs sharing
 * a batchId (status='queued'), then calls dispatchReady() to claim up to the
 * concurrency cap and start them in parallel. As each job finishes it calls
 * dispatchReady() to refill its slot; the supervisor cron backstops any lost
 * dispatch. No job-to-job chaining.
 *
 * Skips:
 *  - Invalid URLs
 *  - Duplicates within the submitted list (first occurrence wins)
 *  - URLs whose normalized form already has a published/pending_review bundle
 *  - URLs whose discovered brand name already matches a published/pending_review
 *    bundle title (case-insensitive) — catches the same brand reached via a
 *    different URL
 *  - URLs that already have a queued/running job
 *
 * Re-runs in place (instead of inserting a duplicate):
 *  - URLs whose normalized form already has a personal (draft) bundle. The job
 *    is enqueued with targetBundleId set so the pipeline UPDATEs that draft
 *    rather than creating a second one. If several stale drafts exist for the
 *    same URL, the most-recently-updated is targeted and the rest are archived.
 *
 * Body:  { urls: string[] }  (max 150)
 * Response (202): { batchId, enqueued, skipped, outcomes, etaSeconds }
 */
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { requireEditor } from '@/lib/auth/session';
import { db } from '@/lib/db/client';
import { bundles, generationJobs } from '@/lib/db/schema';
import { dispatchReady } from '@/lib/generator/batch';
import { normalizeUrl } from '@/lib/generator/url';
import { prefetchBrandNames } from '@/lib/generator/prefetch-names';
import { env } from '@/lib/env';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';
import { RUN_LEASE_MS } from '@/lib/generator/run-timing';

export const runtime = 'nodejs';
export const maxDuration = 60;

const MAX_BATCH = 150;

const BodySchema = z.object({
  urls: z.array(z.string().min(1).max(2048)).min(1).max(MAX_BATCH),
});

type SkipReason = 'invalid' | 'duplicate' | 'alreadyExists' | 'nameExists' | 'alreadyInFlight';
type Outcome =
  | { url: string; status: 'enqueued'; jobId: string }
  | { url: string; status: 'skipped'; reason: SkipReason };

export async function POST(req: NextRequest) {
  let editor;
  try {
    editor = await requireEditor();
  } catch (res) {
    if (res instanceof Response) return res;
    throw res;
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid body', details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const rawUrls = parsed.data.urls;
  const outcomes: Outcome[] = [];

  // ── 1. Parse, validate, deduplicate ──────────────────────────────────────
  type Candidate = { raw: string; normalized: string };
  const seen = new Set<string>();
  const candidates: Candidate[] = [];

  for (const raw of rawUrls) {
    let normalized: string;
    try {
      normalized = normalizeUrl(raw);
      const u = new URL(normalized);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('not http(s)');
    } catch {
      outcomes.push({ url: raw, status: 'skipped', reason: 'invalid' });
      continue;
    }

    if (seen.has(normalized)) {
      outcomes.push({ url: raw, status: 'skipped', reason: 'duplicate' });
      continue;
    }
    seen.add(normalized);
    candidates.push({ raw, normalized });
  }

  if (candidates.length === 0) {
    return NextResponse.json(
      { batchId: null, enqueued: 0, skipped: buildSkipCounts(outcomes), outcomes, etaSeconds: 0 },
      { status: 202 },
    );
  }

  // ── 2. Check for existing bundles by normalized URL ──────────────────────
  // published / pending_review → skip (already in the library or queue).
  // personal (draft) → re-run in place: target the existing draft so the
  // pipeline UPDATEs it instead of inserting a duplicate. Blocking personal
  // drafts outright was the root cause of URLs that succeeded via single
  // generate being permanently rejected here; re-running avoids that while
  // also avoiding duplicate draft rows.
  const normalizedList = candidates.map((c) => c.normalized);

  // Kick off best-effort brand-name discovery in parallel with the DB lookups
  // below. Resolves to a Map<normalizedUrl, name|null>; null = name unresolved,
  // so that URL falls back to URL-only checking.
  const namesPromise = prefetchBrandNames(normalizedList);

  const existingBundles = await db
    .select({
      id: bundles.id,
      sourceUrlNormalized: bundles.sourceUrlNormalized,
      status: bundles.status,
      updatedAt: bundles.updatedAt,
    })
    .from(bundles)
    .where(
      and(
        inArray(bundles.sourceUrlNormalized, normalizedList),
        inArray(bundles.status, ['published', 'pending_review', 'personal']),
      ),
    );

  // URLs that already have a published/pending_review bundle are skipped.
  const existingNormalized = new Set<string>();
  // URLs whose only existing bundle(s) are personal drafts are re-run in place.
  // Group the drafts per normalized URL so we can target the newest and archive
  // any older duplicates.
  const draftsByUrl = new Map<string, { id: string; updatedAt: Date | null }[]>();
  for (const b of existingBundles) {
    if (!b.sourceUrlNormalized) continue;
    if (b.status === 'published' || b.status === 'pending_review') {
      existingNormalized.add(b.sourceUrlNormalized);
    } else if (b.status === 'personal') {
      const arr = draftsByUrl.get(b.sourceUrlNormalized) ?? [];
      arr.push({ id: b.id, updatedAt: b.updatedAt });
      draftsByUrl.set(b.sourceUrlNormalized, arr);
    }
  }

  // Build re-run targets only for URLs not already covered by a
  // published/pending_review bundle (those skip outright).
  const rerunTargets = new Map<string, { targetId: string; extraIds: string[] }>();
  for (const [norm, drafts] of draftsByUrl) {
    if (existingNormalized.has(norm)) continue;
    drafts.sort((a, b) => (b.updatedAt?.getTime() ?? 0) - (a.updatedAt?.getTime() ?? 0));
    const [target, ...extras] = drafts;
    rerunTargets.set(norm, { targetId: target.id, extraIds: extras.map((e) => e.id) });
  }

  // ── 3. Check for in-flight jobs ───────────────────────────────────────────
  // Scoped to the editor's own jobs (mirrors single-generate). A global check
  // meant that a URL sitting queued in another batch — or from another user's
  // single-generate — would block re-submission here even though it has no
  // relation to this batch.
  // Exclude dead jobs (no progress within the run lease) so a SIGKILL-stranded
  // row doesn't permanently block the same URL from re-submission. A shorter
  // cutoff would let a live run's URL be submitted again (a second paid run).
  const staleCutoff = new Date(Date.now() - RUN_LEASE_MS);
  const inFlightJobs = await db
    .select({ normalizedUrl: generationJobs.normalizedUrl, updatedAt: generationJobs.updatedAt })
    .from(generationJobs)
    .where(
      and(
        eq(generationJobs.userId, editor.id),
        inArray(generationJobs.normalizedUrl, normalizedList),
        inArray(generationJobs.status, ['queued', 'running']),
      ),
    );
  const inFlightNormalized = new Set(
    inFlightJobs
      .filter((j) => j.updatedAt == null || j.updatedAt >= staleCutoff)
      .map((j) => j.normalizedUrl)
      .filter(Boolean) as string[],
  );

  // ── 3b. Check for existing bundles by discovered brand name ──────────────
  // Catches the same brand reached via a different URL (e.g. stripe.com vs
  // stripe.com/payments) that the URL check above misses. Best-effort: any URL
  // whose name couldn't be resolved (null) simply isn't name-checked.
  // Compares lower(trim(name)) against lower(trim(bundles.title)).
  const names = await namesPromise;
  const lowerNames = [
    ...new Set(
      [...names.values()]
        .filter((n): n is string => !!n)
        .map((n) => n.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  const existingNameSet = new Set<string>();
  if (lowerNames.length > 0) {
    const titleExpr = sql<string>`lower(trim(${bundles.title}))`;
    const existingByName = await db
      .select({ lname: titleExpr })
      .from(bundles)
      .where(
        and(
          inArray(titleExpr, lowerNames),
          inArray(bundles.status, ['published', 'pending_review']),
        ),
      );
    for (const row of existingByName) {
      if (row.lname) existingNameSet.add(row.lname);
    }
  }

  // ── 4. Partition into skip / enqueue ─────────────────────────────────────
  // Order: URL match wins → name match → in-flight job.
  const toEnqueue: Candidate[] = [];
  for (const c of candidates) {
    if (existingNormalized.has(c.normalized)) {
      outcomes.push({ url: c.raw, status: 'skipped', reason: 'alreadyExists' });
      continue;
    }
    const discoveredName = names.get(c.normalized);
    if (discoveredName && existingNameSet.has(discoveredName.trim().toLowerCase())) {
      outcomes.push({ url: c.raw, status: 'skipped', reason: 'nameExists' });
      continue;
    }
    if (inFlightNormalized.has(c.normalized)) {
      outcomes.push({ url: c.raw, status: 'skipped', reason: 'alreadyInFlight' });
      continue;
    }
    toEnqueue.push(c);
  }

  if (toEnqueue.length === 0) {
    return NextResponse.json(
      { batchId: null, enqueued: 0, skipped: buildSkipCounts(outcomes), outcomes, etaSeconds: 0 },
      { status: 202 },
    );
  }

  // ── 5. Insert all jobs sharing one batchId, then dispatch up to the cap ───
  const batchId = crypto.randomUUID();

  // Before enqueueing, archive any older duplicate drafts for the URLs we're
  // about to re-run, so re-running collapses the pile-up to a single bundle.
  // Only touches extras for candidates we actually enqueue (not skipped ones).
  const draftExtraIds = toEnqueue.flatMap(
    (c) => rerunTargets.get(c.normalized)?.extraIds ?? [],
  );
  if (draftExtraIds.length > 0) {
    try {
      await db
        .update(bundles)
        .set({ status: 'archived', updatedAt: new Date() })
        .where(inArray(bundles.id, draftExtraIds));
    } catch (err) {
      // Non-fatal: re-run still targets the newest draft; the extras just
      // linger as drafts. Don't fail the batch over cleanup.
      console.warn(
        '[bulk-upload] failed to archive duplicate drafts:',
        safeDiagnosticErrorDetail(err),
      );
    }
  }

  const insertedJobs = await db
    .insert(generationJobs)
    .values(
      toEnqueue.map((c) => ({
        url: c.raw,
        normalizedUrl: c.normalized,
        sourceType: 'url' as const,
        status: 'queued' as const,
        currentStep: 'queued',
        userId: editor.id,
        autoPublish: true,
        // When a personal draft already exists, target it so the pipeline
        // updates that bundle in place instead of inserting a duplicate.
        targetBundleId: rerunTargets.get(c.normalized)?.targetId ?? null,
        batchId,
      })),
    )
    .returning({ id: generationJobs.id, normalizedUrl: generationJobs.normalizedUrl });

  // Build outcome entries for all inserted jobs
  const urlToJobId = new Map(insertedJobs.map((j) => [j.normalizedUrl, j.id]));
  for (const c of toEnqueue) {
    const jobId = urlToJobId.get(c.normalized);
    if (jobId) {
      outcomes.push({ url: c.raw, status: 'enqueued', jobId });
    }
  }

  // Claim up to the concurrency cap and enqueue them in parallel. The rows are
  // already durable, so a failed dispatch here is recoverable — the supervisor
  // cron picks up the still-queued jobs on its next tick. We therefore don't
  // 500 the request on a dispatch error; the batch will start within ~60s.
  try {
    await dispatchReady();
  } catch (err) {
    console.error(
      '[bulk-upload] initial dispatchReady failed (supervisor will recover):',
      safeDiagnosticErrorDetail(err),
    );
  }

  const enqueuedCount = toEnqueue.length;
  // ETA: jobs run BULK_CONCURRENCY-wide, ~3 min each. Wall-clock ≈ number of
  // waves × per-job time.
  const cap = env.BULK_CONCURRENCY;
  const etaSeconds = enqueuedCount > 0 ? Math.ceil(enqueuedCount / cap) * 180 : 0;

  return NextResponse.json(
    { batchId, enqueued: enqueuedCount, skipped: buildSkipCounts(outcomes), outcomes, etaSeconds },
    { status: 202 },
  );
}

function buildSkipCounts(outcomes: Outcome[]) {
  return {
    duplicate: outcomes.filter((o) => o.status === 'skipped' && o.reason === 'duplicate').length,
    alreadyExists: outcomes.filter((o) => o.status === 'skipped' && o.reason === 'alreadyExists').length,
    nameExists: outcomes.filter((o) => o.status === 'skipped' && o.reason === 'nameExists').length,
    alreadyInFlight: outcomes.filter((o) => o.status === 'skipped' && o.reason === 'alreadyInFlight').length,
    invalid: outcomes.filter((o) => o.status === 'skipped' && o.reason === 'invalid').length,
  };
}
