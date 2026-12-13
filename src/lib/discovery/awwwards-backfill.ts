/**
 * Daily Awwwards backfill.
 *
 * Walks the Awwwards Sites of the Day listing from the newest winner back one
 * year, and starts a generation for each winner whose overall jury score is at
 * least AWWWARDS_MIN_SCORE (7.40 / 10), at most BACKFILL_DAILY_LIMIT (10) per
 * UTC day. Run by the /api/cron/awwwards-backfill cron; once the year is done
 * it keeps picking up each new winner. Every run starts from the newest
 * winner, so a new Site of the Day is scored before any older one and is
 * never left behind by the backlog.
 *
 * Every winner it looks at is recorded once as an 'awwwards' discovery
 * candidate, so no page is fetched twice across days:
 *   - score below 7.40          → rejected ('awwwards_score_below_min')
 *   - not a product host, on the blocklist, already a candidate or a bundle
 *                               → rejected / duplicate (pre-guardrail)
 *   - otherwise                 → approved, no reviewing editor, and a
 *                                 generation job whose batchId is the
 *                                 candidate id (see generator/economy-run.ts)
 * A winner whose Awwwards page can't be read (bot protection) is not
 * recorded, so a later day tries it again; three in a row end the run.
 *
 * The generation runs as an economy run: the companion uses the cheapest
 * Claude model, and a site that blocks bots fails at the scrape step without a
 * paid proxy retry, so it is skipped. Jobs are auto-publish: a bundle goes
 * live only when it also clears the normal auto-publish bar (no lint errors,
 * quality score 70+), otherwise it waits in the editors' review queue.
 */
import { db } from '@/lib/db/client';
import { discoveryCandidates, generationJobs } from '@/lib/db/schema';
import {
  countAutoStartedSince,
  existingCandidateSourceIds,
  getSourceRunStatus,
  insertDecidedCandidate,
  oldestEditorId,
  recordSourceRun,
} from '@/lib/db/queries/discovery';
import { dispatchReady } from '@/lib/generator/batch';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';
import { BACKFILL_ERROR_STATUS, backfillAlertFor, sendBackfillAlert } from './backfill-alert';
import { screenCandidate } from './guardrail';
import {
  AWWWARDS_MIN_SCORE,
  awwwardsListingUrl,
  cardToCandidate,
  createAwwwardsFetcher,
  isAwwwardsListing,
  parseAwwwardsListing,
  parseAwwwardsScore,
  type AwwwardsCard,
} from './sources/awwwards';

export const AWWWARDS_SOURCE = 'awwwards';
/** Most generations the backfill starts per UTC calendar day. */
export const BACKFILL_DAILY_LIMIT = 10;
/** How far back award dates reach. */
export const BACKFILL_LOOKBACK_DAYS = 365;
export const SCORE_BELOW_MIN_REASON = 'awwwards_score_below_min';

// Politeness and time limits for one run (the cron allows 300s).
const REQUEST_INTERVAL_MS = 3_000;
const MAX_AWWWARDS_REQUESTS = 60;
const MAX_LISTING_PAGES = 10;
const RUN_BUDGET_MS = 230_000;
const MAX_CONSECUTIVE_UNREADABLE = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

export type BackfillStop =
  | 'daily_limit'
  | 'reached_one_year'
  | 'listing_end'
  | 'request_budget'
  | 'time_budget'
  | 'awwwards_blocked'
  | 'no_editor';

export interface BackfillSummary {
  started: { url: string; score: number; jobId: string }[];
  belowMin: number;
  screenedOut: number;
  unreadable: number;
  alreadySeen: number;
  awwwardsRequests: number;
  viaFirecrawl: boolean;
  stoppedBecause: BackfillStop;
}

/** The decision for a winner once its score is known. Pure. */
export function scoreDecision(score: number): 'start' | 'below_min' {
  return score >= AWWWARDS_MIN_SCORE ? 'start' : 'below_min';
}

/**
 * Midnight UTC of the day `now` falls in: the daily limit counts generations
 * started since then. A calendar day (not the last 24 hours) means a manual
 * run late in one day doesn't use up the next day's scheduled run. Pure.
 */
export function startOfUtcDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** Whether a card is older than the backfill window (undated cards are not). Pure. */
export function isBeforeWindow(card: Pick<AwwwardsCard, 'awardedAt'>, now: Date): boolean {
  if (!card.awardedAt) return false;
  return card.awardedAt.getTime() < now.getTime() - BACKFILL_LOOKBACK_DAYS * DAY_MS;
}

/**
 * Approve the candidate and create its generation job in one transaction, so
 * a failed insert can't leave an approved candidate with no run.
 */
async function approveAndQueue(
  card: AwwwardsCard,
  score: number,
  screen: { normalizedUrl: string; fingerprint: string },
  ownerId: string,
  now: Date,
): Promise<string | null> {
  const raw = cardToCandidate(card, score);
  return db.transaction(async (tx) => {
    const [candidate] = await tx
      .insert(discoveryCandidates)
      .values({
        source: AWWWARDS_SOURCE,
        sourceId: raw.sourceId,
        sourceUrl: raw.sourceUrl,
        rawContent: raw.rawContent,
        contentFingerprint: screen.fingerprint,
        authorHandle: raw.authorHandle,
        authorUrl: raw.authorUrl,
        status: 'approved',
        reviewedAt: now,
        classifierNotes: `Started by the Awwwards backfill: Site of the Day scoring ${score.toFixed(2)} / 10.`,
      })
      .onConflictDoNothing({ target: [discoveryCandidates.source, discoveryCandidates.sourceId] })
      .returning({ id: discoveryCandidates.id });
    if (!candidate) return null;
    const [job] = await tx
      .insert(generationJobs)
      .values({
        url: card.siteUrl,
        normalizedUrl: screen.normalizedUrl,
        sourceType: 'url',
        status: 'queued',
        currentStep: 'queued',
        userId: ownerId,
        autoPublish: true,
        // Marks the job as an economy run (generator/economy-run.ts).
        batchId: candidate.id,
      })
      .returning({ id: generationJobs.id });
    return job?.id ?? null;
  });
}

export async function runAwwwardsBackfill(now: Date = new Date()): Promise<BackfillSummary> {
  const startedAt = Date.now();
  const summary: BackfillSummary = {
    started: [],
    belowMin: 0,
    screenedOut: 0,
    unreadable: 0,
    alreadySeen: 0,
    awwwardsRequests: 0,
    viaFirecrawl: false,
    stoppedBecause: 'listing_end',
  };

  const since = startOfUtcDay(now);
  let remaining = BACKFILL_DAILY_LIMIT - (await countAutoStartedSince(AWWWARDS_SOURCE, since));
  if (remaining <= 0) {
    summary.stoppedBecause = 'daily_limit';
    return summary;
  }
  const ownerId = await oldestEditorId();
  if (!ownerId) {
    summary.stoppedBecause = 'no_editor';
    console.error('[awwwards-backfill] no editor exists to own its generations; started nothing');
    await sendBackfillAlert('no_editor');
    return summary;
  }

  const fetcher = createAwwwardsFetcher({ minIntervalMs: REQUEST_INTERVAL_MS });
  let unreadableInRow = 0;

  const outOfBudget = (): BackfillStop | null => {
    if (fetcher.requests >= MAX_AWWWARDS_REQUESTS) return 'request_budget';
    if (Date.now() - startedAt > RUN_BUDGET_MS) return 'time_budget';
    return null;
  };

  try {
    pages: for (let page = 1; page <= MAX_LISTING_PAGES; page++) {
      const budget = outOfBudget();
      if (budget) {
        summary.stoppedBecause = budget;
        break;
      }
      let listing: string;
      try {
        listing = await fetcher.get(awwwardsListingUrl(page), isAwwwardsListing);
      } catch (err) {
        console.warn(`[awwwards-backfill] listing page ${page} unavailable:`, safeDiagnosticErrorDetail(err));
        summary.stoppedBecause = 'awwwards_blocked';
        break;
      }
      const cards = parseAwwwardsListing(listing);
      if (cards.length === 0) {
        summary.stoppedBecause = 'listing_end';
        break;
      }
      const seen = await existingCandidateSourceIds(
        AWWWARDS_SOURCE,
        cards.map((c) => c.id),
      );

      for (const card of cards) {
        if (isBeforeWindow(card, now)) {
          summary.stoppedBecause = 'reached_one_year';
          break pages;
        }
        if (seen.has(card.id)) {
          summary.alreadySeen += 1;
          continue;
        }
        const cardBudget = outOfBudget();
        if (cardBudget) {
          summary.stoppedBecause = cardBudget;
          break pages;
        }

        let score: number | null = null;
        try {
          score = parseAwwwardsScore(
            await fetcher.get(card.awwwardsUrl, (html) => parseAwwwardsScore(html) != null),
          );
        } catch (err) {
          console.warn(`[awwwards-backfill] score unavailable for ${card.slug}:`, safeDiagnosticErrorDetail(err));
        }
        if (score == null) {
          summary.unreadable += 1;
          unreadableInRow += 1;
          if (unreadableInRow >= MAX_CONSECUTIVE_UNREADABLE) {
            summary.stoppedBecause = 'awwwards_blocked';
            break pages;
          }
          continue;
        }
        unreadableInRow = 0;

        const raw = cardToCandidate(card, score);
        if (scoreDecision(score) === 'below_min') {
          await insertDecidedCandidate({
            source: AWWWARDS_SOURCE,
            ...raw,
            status: 'rejected',
            rejectedReason: SCORE_BELOW_MIN_REASON,
            decidedAt: now,
          });
          summary.belowMin += 1;
          continue;
        }

        const screen = await screenCandidate(card.siteUrl);
        if (!screen.ok) {
          await insertDecidedCandidate({
            source: AWWWARDS_SOURCE,
            ...raw,
            status: screen.reason.startsWith('duplicate') ? 'duplicate' : 'rejected',
            rejectedReason: screen.reason,
            decidedAt: now,
          });
          summary.screenedOut += 1;
          continue;
        }

        // Re-count right before starting, in case another run started some.
        remaining = Math.min(
          remaining,
          BACKFILL_DAILY_LIMIT - (await countAutoStartedSince(AWWWARDS_SOURCE, since)),
        );
        if (remaining <= 0) {
          summary.stoppedBecause = 'daily_limit';
          break pages;
        }
        const jobId = await approveAndQueue(card, score, screen, ownerId, now);
        if (!jobId) continue;
        summary.started.push({ url: card.siteUrl, score, jobId });
        remaining -= 1;
        if (remaining <= 0) {
          summary.stoppedBecause = 'daily_limit';
          break pages;
        }
      }
    }
  } finally {
    summary.awwwardsRequests = fetcher.requests;
    summary.viaFirecrawl = fetcher.viaFirecrawl;
  }

  if (summary.started.length > 0) {
    // The rows are durable; if dispatch fails the supervisor cron starts them.
    await dispatchReady().catch((err: unknown) => {
      console.error('[awwwards-backfill] dispatch failed (supervisor will recover):', safeDiagnosticErrorDetail(err));
    });
  }
  const blocked = summary.stoppedBecause === 'awwwards_blocked';
  // Read before recordSourceRun overwrites it: two blocked runs in a row alert.
  const previousStatus = await getSourceRunStatus(AWWWARDS_SOURCE).catch(() => null);
  await recordSourceRun(AWWWARDS_SOURCE, {
    lastRunStatus: blocked ? BACKFILL_ERROR_STATUS : 'ok',
    itemsFound: summary.started.length + summary.belowMin + summary.screenedOut,
    errors: summary.stoppedBecause === 'awwwards_blocked' ? 'Awwwards pages could not be read' : null,
  }).catch(() => {
    /* best-effort bookkeeping */
  });
  const alert = backfillAlertFor(blocked ? 'blocked' : 'ok', previousStatus);
  if (alert) await sendBackfillAlert(alert);
  console.info(
    `[awwwards-backfill] started ${summary.started.length}, below ${AWWWARDS_MIN_SCORE} ${summary.belowMin}, ` +
      `screened out ${summary.screenedOut}, unreadable ${summary.unreadable}, ` +
      `${summary.awwwardsRequests} Awwwards requests${summary.viaFirecrawl ? ' (via Firecrawl)' : ''}, ` +
      `stopped: ${summary.stoppedBecause}`,
  );
  return summary;
}
