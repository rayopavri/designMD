/**
 * Editor actions on a discovery candidate (P2-3).
 *
 * Generate hands the URL to the normal generation pipeline as a one-job batch
 * owned by the editor, with autoPublish off: the result lands as the editor's
 * private draft, which they check and publish with the existing one-click
 * Publish button. Discovery never puts an unreviewed bundle in the library.
 */
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { bundles, discoveryCandidates, generationJobs } from '@/lib/db/schema';
import { getCandidateById, recordCandidateReview } from '@/lib/db/queries/discovery';
import { dispatchReady } from '@/lib/generator/batch';
import { RUN_LEASE_MS } from '@/lib/generator/run-timing';
import { normalizeUrl } from '@/lib/generator/url';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';

export type ReviewResult =
  | { ok: true; jobId?: string }
  | { ok: false; status: 404 | 409; error: string };

const REVIEWABLE = new Set(['unclassified', 'classified', 'auto_drafted', 'queued_for_review']);

export async function generateFromCandidate(candidateId: string, editorId: string): Promise<ReviewResult> {
  const candidate = await getCandidateById(candidateId);
  if (!candidate) return { ok: false, status: 404, error: 'Candidate not found' };
  if (!REVIEWABLE.has(candidate.status)) {
    return { ok: false, status: 409, error: `Already ${candidate.status}` };
  }

  let normalized: string;
  try {
    normalized = normalizeUrl(candidate.sourceUrl);
  } catch {
    return { ok: false, status: 409, error: 'The candidate URL is not valid' };
  }

  // Someone may have generated this site since discovery found it.
  const existing = await db
    .select({ id: bundles.id })
    .from(bundles)
    .where(
      and(
        eq(bundles.sourceUrlNormalized, normalized),
        inArray(bundles.status, ['published', 'pending_review']),
      ),
    )
    .limit(1);
  if (existing.length > 0) {
    await db
      .update(discoveryCandidates)
      .set({ status: 'duplicate', reviewedBy: editorId, reviewedAt: new Date(), promotedToBundleId: existing[0].id })
      .where(eq(discoveryCandidates.id, candidateId));
    return { ok: false, status: 409, error: 'This site is already in the library' };
  }

  const staleCutoff = new Date(Date.now() - RUN_LEASE_MS);
  const inFlight = await db
    .select({ id: generationJobs.id, updatedAt: generationJobs.updatedAt })
    .from(generationJobs)
    .where(and(eq(generationJobs.normalizedUrl, normalized), inArray(generationJobs.status, ['queued', 'running'])));
  if (inFlight.some((j) => j.updatedAt == null || j.updatedAt >= staleCutoff)) {
    return { ok: false, status: 409, error: 'A generation for this site is already running' };
  }

  // Claim the candidate first, so a double click can't start two paid runs.
  if (!(await recordCandidateReview(candidateId, editorId, { status: 'approved' }))) {
    return { ok: false, status: 409, error: 'Another editor just acted on this candidate' };
  }

  const [job] = await db
    .insert(generationJobs)
    .values({
      url: candidate.sourceUrl,
      normalizedUrl: normalized,
      sourceType: 'url',
      status: 'queued',
      currentStep: 'queued',
      userId: editorId,
      autoPublish: false,
      batchId: crypto.randomUUID(),
    })
    .returning({ id: generationJobs.id });

  // The job row is durable; if dispatch fails the supervisor cron starts it.
  try {
    await dispatchReady();
  } catch (err) {
    console.error('[discovery] dispatch after generate failed (supervisor will recover):', safeDiagnosticErrorDetail(err));
  }
  return { ok: true, jobId: job?.id };
}

export async function rejectCandidate(candidateId: string, editorId: string, reason: string): Promise<ReviewResult> {
  const candidate = await getCandidateById(candidateId);
  if (!candidate) return { ok: false, status: 404, error: 'Candidate not found' };
  const changed = await recordCandidateReview(candidateId, editorId, { status: 'rejected', reason });
  if (!changed) return { ok: false, status: 409, error: `Already ${candidate.status}` };
  return { ok: true };
}
