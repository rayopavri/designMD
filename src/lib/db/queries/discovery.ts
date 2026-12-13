/**
 * Discovery candidate queries.
 *
 * Centralises reads/writes for the Phase 2 discovery pipeline so the fetch
 * worker, the (future) classifier, and the /admin/discovery surface share one
 * access layer — mirrors queries/bundles.ts. All discovery writes go here.
 */
import { and, asc, count, desc, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  bundleStatus,
  bundles,
  users,
  candidateStatus,
  discoveryCandidates,
  discoverySourceState,
  guardrailRejections,
} from '@/lib/db/schema';

type DiscoveryCandidate = typeof discoveryCandidates.$inferSelect;
type CandidateStatus = (typeof candidateStatus.enumValues)[number];

// Active bundle statuses that should block re-discovery of the same source URL.
// Mirrors the partial unique index guarding active bundles per source URL.
const ACTIVE_BUNDLE_STATUSES: (typeof bundleStatus.enumValues)[number][] = [
  'personal',
  'pending_review',
  'published',
  'flagged',
];

export interface NewCandidate {
  source: string;
  sourceId: string;
  sourceUrl: string;
  rawContent?: string | null;
  contentFingerprint?: string | null;
  authorName?: string | null;
  authorHandle?: string | null;
  authorUrl?: string | null;
  authorEmail?: string | null;
  license?: string | null;
}

/**
 * Insert a candidate, ignoring re-discoveries of the same (source, source_id)
 * via uq_candidates_source. Returns the new row id, or null when the row
 * already existed (conflict → nothing returned).
 */
export async function insertCandidate(input: NewCandidate): Promise<string | null> {
  const rows = await db
    .insert(discoveryCandidates)
    .values({
      source: input.source,
      sourceId: input.sourceId,
      sourceUrl: input.sourceUrl,
      rawContent: input.rawContent ?? null,
      contentFingerprint: input.contentFingerprint ?? null,
      authorName: input.authorName ?? null,
      authorHandle: input.authorHandle ?? null,
      authorUrl: input.authorUrl ?? null,
      authorEmail: input.authorEmail ?? null,
      license: input.license ?? null,
    })
    .onConflictDoNothing({
      target: [discoveryCandidates.source, discoveryCandidates.sourceId],
    })
    .returning({ id: discoveryCandidates.id });
  return rows[0]?.id ?? null;
}

/** Cross-source dedup: has any candidate already been recorded for this fingerprint? */
export async function candidateExistsByFingerprint(fingerprint: string): Promise<boolean> {
  const rows = await db
    .select({ id: discoveryCandidates.id })
    .from(discoveryCandidates)
    .where(eq(discoveryCandidates.contentFingerprint, fingerprint))
    .limit(1);
  return rows.length > 0;
}

/** Dedup vs the live library: is this normalized URL already an active bundle? */
export async function activeBundleExistsByNormalizedUrl(normalizedUrl: string): Promise<boolean> {
  const rows = await db
    .select({ id: bundles.id })
    .from(bundles)
    .where(
      and(
        eq(bundles.sourceUrlNormalized, normalizedUrl),
        inArray(bundles.status, ACTIVE_BUNDLE_STATUSES),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export async function listCandidatesByStatus(
  status: CandidateStatus,
  limit = 50,
): Promise<DiscoveryCandidate[]> {
  return db
    .select()
    .from(discoveryCandidates)
    .where(eq(discoveryCandidates.status, status))
    .orderBy(desc(discoveryCandidates.discoveredAt))
    .limit(limit);
}

export interface GuardrailRejectionInput {
  layer: string;
  url: string;
  reason: string;
  details?: Record<string, unknown>;
}

/** Log a discovery-workflow guardrail rejection (workflow is fixed to 'discovery'). */
export async function logGuardrailRejection(input: GuardrailRejectionInput): Promise<void> {
  await db.insert(guardrailRejections).values({
    workflow: 'discovery',
    layer: input.layer,
    url: input.url,
    reason: input.reason,
    details: input.details ?? null,
  });
}

export interface SourceRunResult {
  lastCursor?: string | null;
  lastRunStatus: string;
  itemsFound: number;
  errors?: string | null;
}

/** A source's last recorded run status, or null when it has never run. */
export async function getSourceRunStatus(source: string): Promise<string | null> {
  const [row] = await db
    .select({ status: discoverySourceState.lastRunStatus })
    .from(discoverySourceState)
    .where(eq(discoverySourceState.source, source))
    .limit(1);
  return row?.status ?? null;
}

/** Upsert per-source run state (cursor + counts) keyed on source. */
export async function recordSourceRun(source: string, result: SourceRunResult): Promise<void> {
  const fields = {
    lastRunAt: new Date(),
    lastCursor: result.lastCursor ?? null,
    lastRunStatus: result.lastRunStatus,
    itemsFound: result.itemsFound,
    errors: result.errors ?? null,
  };
  await db
    .insert(discoverySourceState)
    .values({ source, ...fields })
    .onConflictDoUpdate({ target: discoverySourceState.source, set: fields });
}

// ── Classification (P2-2) ────────────────────────────────────────────────────

export interface CandidateForClassify {
  id: string;
  source: string;
  sourceUrl: string;
  rawContent: string | null;
  status: CandidateStatus;
}

export async function getCandidateForClassify(id: string): Promise<CandidateForClassify | null> {
  const rows = await db
    .select({
      id: discoveryCandidates.id,
      source: discoveryCandidates.source,
      sourceUrl: discoveryCandidates.sourceUrl,
      rawContent: discoveryCandidates.rawContent,
      status: discoveryCandidates.status,
    })
    .from(discoveryCandidates)
    .where(eq(discoveryCandidates.id, id))
    .limit(1);
  return rows[0] ?? null;
}

export interface ClassificationWrite {
  isSafe: boolean;
  isRelevant: boolean;
  isAiGenerated: boolean;
  contentQuality: number;
  specificityScore: number;
  compositeScore: number;
  suggestedCategory: string | null;
  suggestedStyle: string[];
  classifierNotes: string;
  /** Set to reject the candidate outright (unsafe / irrelevant). */
  rejectedReason: string | null;
}

/**
 * Store a classification. Only an `unclassified` row is updated, so a repeated
 * delivery or an editor who already acted on the row can't be overwritten.
 * Returns false when nothing was updated.
 */
export async function saveClassification(id: string, result: ClassificationWrite): Promise<boolean> {
  const rows = await db
    .update(discoveryCandidates)
    .set({
      classifiedAt: new Date(),
      isSafe: result.isSafe,
      isRelevant: result.isRelevant,
      isAiGenerated: result.isAiGenerated,
      contentQuality: result.contentQuality,
      specificityScore: result.specificityScore,
      compositeScore: result.compositeScore,
      suggestedCategory: result.suggestedCategory,
      suggestedStyle: result.suggestedStyle,
      classifierNotes: result.classifierNotes,
      status: result.rejectedReason ? 'rejected' : 'classified',
      rejectedReason: result.rejectedReason,
    })
    .where(and(eq(discoveryCandidates.id, id), eq(discoveryCandidates.status, 'unclassified')))
    .returning({ id: discoveryCandidates.id });
  return rows.length > 0;
}

/**
 * Candidates still waiting for the classifier, oldest first. Bounded to recent
 * discoveries so a row that keeps failing stops costing money after a while.
 */
export async function listUnclassifiedIds(maxAgeDays: number, limit: number): Promise<string[]> {
  const since = new Date(Date.now() - maxAgeDays * 24 * 60 * 60 * 1000);
  const rows = await db
    .select({ id: discoveryCandidates.id })
    .from(discoveryCandidates)
    .where(and(eq(discoveryCandidates.status, 'unclassified'), gte(discoveryCandidates.discoveredAt, since)))
    .orderBy(asc(discoveryCandidates.discoveredAt))
    .limit(limit);
  return rows.map((r) => r.id);
}

// ── Review surface (P2-3) ────────────────────────────────────────────────────

export type ReviewCandidate = Pick<
  DiscoveryCandidate,
  | 'id'
  | 'source'
  | 'sourceUrl'
  | 'rawContent'
  | 'authorHandle'
  | 'authorUrl'
  | 'license'
  | 'discoveredAt'
  | 'classifiedAt'
  | 'isAiGenerated'
  | 'contentQuality'
  | 'specificityScore'
  | 'compositeScore'
  | 'suggestedCategory'
  | 'suggestedStyle'
  | 'classifierNotes'
  | 'status'
  | 'rejectedReason'
  | 'reviewedAt'
  | 'promotedToBundleId'
>;

/** Candidates in one status for the admin page. Classified rows rank by score. */
export async function listCandidatesForReview(status: CandidateStatus, limit = 100): Promise<ReviewCandidate[]> {
  const order =
    status === 'classified'
      ? [sql`${discoveryCandidates.compositeScore} desc nulls last`, desc(discoveryCandidates.discoveredAt)]
      : [desc(sql`coalesce(${discoveryCandidates.reviewedAt}, ${discoveryCandidates.classifiedAt}, ${discoveryCandidates.discoveredAt})`)];
  return db
    .select({
      id: discoveryCandidates.id,
      source: discoveryCandidates.source,
      sourceUrl: discoveryCandidates.sourceUrl,
      rawContent: discoveryCandidates.rawContent,
      authorHandle: discoveryCandidates.authorHandle,
      authorUrl: discoveryCandidates.authorUrl,
      license: discoveryCandidates.license,
      discoveredAt: discoveryCandidates.discoveredAt,
      classifiedAt: discoveryCandidates.classifiedAt,
      isAiGenerated: discoveryCandidates.isAiGenerated,
      contentQuality: discoveryCandidates.contentQuality,
      specificityScore: discoveryCandidates.specificityScore,
      compositeScore: discoveryCandidates.compositeScore,
      suggestedCategory: discoveryCandidates.suggestedCategory,
      suggestedStyle: discoveryCandidates.suggestedStyle,
      classifierNotes: discoveryCandidates.classifierNotes,
      status: discoveryCandidates.status,
      rejectedReason: discoveryCandidates.rejectedReason,
      reviewedAt: discoveryCandidates.reviewedAt,
      promotedToBundleId: discoveryCandidates.promotedToBundleId,
    })
    .from(discoveryCandidates)
    .where(eq(discoveryCandidates.status, status))
    .orderBy(...order)
    .limit(limit);
}

export async function countCandidatesByStatus(): Promise<Partial<Record<CandidateStatus, number>>> {
  const rows = await db
    .select({ status: discoveryCandidates.status, n: count() })
    .from(discoveryCandidates)
    .groupBy(discoveryCandidates.status);
  return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
}

export async function listSourceStates() {
  return db.select().from(discoverySourceState).orderBy(asc(discoverySourceState.source));
}

export async function getCandidateById(id: string): Promise<DiscoveryCandidate | null> {
  const rows = await db.select().from(discoveryCandidates).where(eq(discoveryCandidates.id, id)).limit(1);
  return rows[0] ?? null;
}

/**
 * Record an editor's decision. Only rows still awaiting review change, so two
 * editors clicking at once can't both act. Returns false when nothing changed.
 */
export async function recordCandidateReview(
  id: string,
  editorId: string,
  decision: { status: 'approved' } | { status: 'rejected'; reason: string },
): Promise<boolean> {
  const rows = await db
    .update(discoveryCandidates)
    .set({
      status: decision.status,
      rejectedReason: decision.status === 'rejected' ? decision.reason : null,
      reviewedBy: editorId,
      reviewedAt: new Date(),
    })
    .where(
      and(
        eq(discoveryCandidates.id, id),
        inArray(discoveryCandidates.status, ['unclassified', 'classified', 'auto_drafted', 'queued_for_review']),
      ),
    )
    .returning({ id: discoveryCandidates.id });
  return rows.length > 0;
}

/**
 * Link approved candidates to the bundle their generation produced, matched by
 * normalized source URL. Called when the review page loads, so the link
 * appears once the pipeline has written the bundle.
 */
export async function linkApprovedCandidatesToBundles(
  pairs: { candidateId: string; normalizedUrl: string }[],
): Promise<void> {
  if (pairs.length === 0) return;
  const found = await db
    .select({ id: bundles.id, normalized: bundles.sourceUrlNormalized })
    .from(bundles)
    .where(
      and(
        inArray(
          bundles.sourceUrlNormalized,
          pairs.map((p) => p.normalizedUrl),
        ),
        inArray(bundles.status, ACTIVE_BUNDLE_STATUSES),
      ),
    );
  const byUrl = new Map(found.map((b) => [b.normalized, b.id]));
  for (const pair of pairs) {
    const bundleId = byUrl.get(pair.normalizedUrl);
    if (!bundleId) continue;
    await db
      .update(discoveryCandidates)
      .set({ promotedToBundleId: bundleId })
      .where(and(eq(discoveryCandidates.id, pair.candidateId), isNull(discoveryCandidates.promotedToBundleId)));
  }
}

// ── Weekly summary (P2-3 / B-5) ──────────────────────────────────────────────

export interface DiscoveryWeekStats {
  newSince: number;
  rejectedSince: number;
  awaitingReview: number;
}

export async function discoveryStatsSince(since: Date): Promise<DiscoveryWeekStats> {
  const [row] = await db
    .select({
      newSince: sql<number>`count(*) filter (where ${discoveryCandidates.discoveredAt} >= ${since})`,
      rejectedSince: sql<number>`count(*) filter (where ${discoveryCandidates.status} = 'rejected' and coalesce(${discoveryCandidates.reviewedAt}, ${discoveryCandidates.classifiedAt}) >= ${since})`,
      awaitingReview: sql<number>`count(*) filter (where ${discoveryCandidates.status} = 'classified')`,
    })
    .from(discoveryCandidates);
  return {
    newSince: Number(row?.newSince ?? 0),
    rejectedSince: Number(row?.rejectedSince ?? 0),
    awaitingReview: Number(row?.awaitingReview ?? 0),
  };
}

export async function listEditorEmails(): Promise<string[]> {
  const rows = await db.select({ email: users.email }).from(users).where(eq(users.isEditor, true));
  return rows.map((r) => r.email).filter(Boolean);
}

/** Slug and status for bundles discovery candidates point at, keyed by id. */
export async function bundleLinksById(ids: string[]): Promise<Map<string, { slug: string; status: string }>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: bundles.id, slug: bundles.slug, status: bundles.status })
    .from(bundles)
    .where(inArray(bundles.id, ids));
  return new Map(rows.map((r) => [r.id, { slug: r.slug, status: r.status }]));
}

// ── Awwwards backfill ────────────────────────────────────────────────────────

/** Which of these source ids already have a candidate row for `source`. */
export async function existingCandidateSourceIds(source: string, sourceIds: string[]): Promise<Set<string>> {
  if (sourceIds.length === 0) return new Set();
  const rows = await db
    .select({ sourceId: discoveryCandidates.sourceId })
    .from(discoveryCandidates)
    .where(and(eq(discoveryCandidates.source, source), inArray(discoveryCandidates.sourceId, sourceIds)));
  return new Set(rows.map((r) => r.sourceId));
}

/**
 * Generations the backfill started since `since`: candidates of `source` it
 * approved itself (no reviewing editor).
 */
export async function countAutoStartedSince(source: string, since: Date): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(discoveryCandidates)
    .where(
      and(
        eq(discoveryCandidates.source, source),
        eq(discoveryCandidates.status, 'approved'),
        isNull(discoveryCandidates.reviewedBy),
        gte(discoveryCandidates.reviewedAt, since),
      ),
    );
  return Number(row?.n ?? 0);
}

/** The longest-standing editor, who owns generations the backfill starts. */
export async function oldestEditorId(): Promise<string | null> {
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.isEditor, true))
    .orderBy(asc(users.createdAt))
    .limit(1);
  return row?.id ?? null;
}

/**
 * Record a candidate the backfill has already decided on (rejected, duplicate
 * or approved), ignoring one that exists. Returns the new id, or null.
 */
export async function insertDecidedCandidate(
  input: NewCandidate & { status: CandidateStatus; rejectedReason?: string | null; decidedAt: Date },
): Promise<string | null> {
  const rows = await db
    .insert(discoveryCandidates)
    .values({
      source: input.source,
      sourceId: input.sourceId,
      sourceUrl: input.sourceUrl,
      rawContent: input.rawContent ?? null,
      contentFingerprint: input.contentFingerprint ?? null,
      authorHandle: input.authorHandle ?? null,
      authorUrl: input.authorUrl ?? null,
      license: input.license ?? null,
      status: input.status,
      rejectedReason: input.rejectedReason ?? null,
      reviewedAt: input.decidedAt,
    })
    .onConflictDoNothing({ target: [discoveryCandidates.source, discoveryCandidates.sourceId] })
    .returning({ id: discoveryCandidates.id });
  return rows[0]?.id ?? null;
}
