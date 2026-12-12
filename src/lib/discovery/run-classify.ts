/**
 * Classify one discovery candidate (P2-2) and queue classification work.
 *
 * The DB is the source of truth: a candidate is pending while its status is
 * `unclassified`, so a lost queue message is recovered by the next discovery
 * run re-queuing the backlog (reconcileClassifyBacklog), not by workers
 * chaining to each other.
 */
import { enqueueTask } from '@/lib/queue';
import {
  getCandidateForClassify,
  listUnclassifiedIds,
  logGuardrailRejection,
  saveClassification,
} from '@/lib/db/queries/discovery';
import { safeDiagnosticUrl } from '@/lib/security/diagnostics';
import { classifyWithHaiku } from './classify';

/** Seconds between queued classify calls, so a batch doesn't burst Anthropic. */
const CLASSIFY_STAGGER_SECONDS = 3;
/** Unclassified rows older than this are left alone (they keep failing). */
const BACKLOG_MAX_AGE_DAYS = 21;
const BACKLOG_LIMIT = 100;

export type ClassifyOutcome =
  | { status: 'missing' }
  | { status: 'skipped'; current: string }
  | { status: 'classified'; compositeScore: number }
  | { status: 'rejected'; reason: string };

export async function runClassify(candidateId: string): Promise<ClassifyOutcome> {
  const candidate = await getCandidateForClassify(candidateId);
  if (!candidate) return { status: 'missing' };
  if (candidate.status !== 'unclassified') return { status: 'skipped', current: candidate.status };

  const { classification, compositeScore, rejectionReason } = await classifyWithHaiku({
    source: candidate.source,
    sourceUrl: candidate.sourceUrl,
    rawContent: candidate.rawContent,
  });

  const saved = await saveClassification(candidate.id, {
    isSafe: classification.isSafe,
    isRelevant: classification.isRelevant,
    isAiGenerated: classification.isAiGenerated,
    contentQuality: classification.contentQuality,
    specificityScore: classification.specificityScore,
    compositeScore,
    suggestedCategory: classification.suggestedCategory,
    suggestedStyle: classification.suggestedStyle,
    classifierNotes: classification.notes,
    rejectedReason: rejectionReason,
  });
  // Someone (an editor, or a duplicate delivery) got there first.
  if (!saved) return { status: 'skipped', current: 'changed_during_classify' };

  if (rejectionReason) {
    await logGuardrailRejection({
      layer: 'classifier',
      url: safeDiagnosticUrl(candidate.sourceUrl),
      reason: rejectionReason,
      details: { candidateId: candidate.id },
    });
    return { status: 'rejected', reason: rejectionReason };
  }
  return { status: 'classified', compositeScore };
}

/** Queue one classify task per id, spaced out. Returns how many were queued. */
export async function enqueueClassify(candidateIds: string[]): Promise<number> {
  let queued = 0;
  for (const [i, candidateId] of candidateIds.entries()) {
    await enqueueTask('discover-classify', { candidateId }, { delaySeconds: i * CLASSIFY_STAGGER_SECONDS });
    queued += 1;
  }
  return queued;
}

/** Re-queue every recent candidate still waiting for the classifier. */
export async function reconcileClassifyBacklog(): Promise<number> {
  const ids = await listUnclassifiedIds(BACKLOG_MAX_AGE_DAYS, BACKLOG_LIMIT);
  return enqueueClassify(ids);
}
