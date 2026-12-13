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
 *   - its Awwwards page is gone (404/410)
 *                               → rejected ('awwwards_page_missing')
 * A winner whose Awwwards page can't be read (refused, a bot challenge, or no
 * score on it) is not recorded, so a later day tries it again; three in a row
 * end the run. Only a refusal switches the run to Firecrawl (paid).
 *
 * A winner whose generation failed on our side (not a site that blocks bots or
 * is down) is started again on a later run, up to MAX_RUN_ATTEMPTS jobs, before
 * the listing walk; re-runs count against the daily limit. Every start takes
 * an advisory lock and re-counts, so two runs at once can't pass the limit,
 * and a site with a generation still queued or running is never started again.
 *
 * The generation runs as an economy run: the companion uses the cheapest
 * Claude model, and a site that blocks bots fails at the scrape step without a
 * paid proxy retry, so it is skipped. Jobs are auto-publish: a bundle goes
 * live only when it also clears the normal auto-publish bar (no lint errors,
 * quality score 70+), otherwise it waits in the editors' review queue.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { discoveryCandidates, generationJobs } from '@/lib/db/schema';
import {
  countAutoStartedSince,
  existingCandidateSourceIds,
  getSourceRunStatus,
  insertDecidedCandidate,
  listRetryableAutoRuns,
  oldestEditorId,
  recordSourceRun,
  type RetryableAutoRun,
} from '@/lib/db/queries/discovery';
import { dispatchReady } from '@/lib/generator/batch';
import { NOT_OUR_SIDE } from '@/lib/generator/failure-alert';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';
import { BACKFILL_BLOCKED_STATUS, backfillAlertFor, sendBackfillAlert } from './backfill-alert';
import { screenCandidate } from './guardrail';
import {
  AWWWARDS_MIN_SCORE,
  AwwwardsFetchError,
  awwwardsListingUrl,
  cardToCandidate,
  createAwwwardsFetcher,
  isAwwwardsListing,
  parseAwwwardsListing,
  parseAwwwardsScore,
  type AwwwardsCard,
  type AwwwardsFetchFailure,
} from './sources/awwwards';

export const AWWWARDS_SOURCE = 'awwwards';
/** Most generations the backfill starts per UTC calendar day. */
export const BACKFILL_DAILY_LIMIT = 10;
/** How far back award dates reach. */
export const BACKFILL_LOOKBACK_DAYS = 365;
export const SCORE_BELOW_MIN_REASON = 'awwwards_score_below_min';
export const PAGE_MISSING_REASON = 'awwwards_page_missing';
/** Most generation jobs one winner gets (the first run plus re-runs). */
export const MAX_RUN_ATTEMPTS = 3;
/** Most failed winners re-queued per run. */
const MAX_RETRIES_PER_RUN = 3;

// Politeness and time limits for one run (the cron allows 300s; a Firecrawl
// fetch can take 60s, so the budget leaves room for one after it runs out).
const REQUEST_INTERVAL_MS = 3_000;
const MAX_AWWWARDS_REQUESTS = 60;
// The request and time budgets stop the walk first; this only bounds it.
const MAX_LISTING_PAGES = 30;
const RUN_BUDGET_MS = 200_000;
const MAX_CONSECUTIVE_UNREADABLE = 3;
// Serialises starts across concurrent runs so the daily limit holds.
const START_LOCK_KEY = 'awwwards-backfill-start';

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
  retried: { url: string; attempt: number; jobId: string }[];
  belowMin: number;
  pageMissing: number;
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

/**
 * What a listing page that couldn't be read means: a missing page, or a later
 * page with no winners on it, is the end of the listing; a refusal, or page 1
 * without winners (the layout may have changed), is a blocked run. Pure.
 */
export function listingFailureStop(kind: AwwwardsFetchFailure, page: number): BackfillStop {
  if (kind === 'missing') return 'listing_end';
  if (kind === 'no_content' && page > 1) return 'listing_end';
  return 'awwwards_blocked';
}

function failureKind(err: unknown): AwwwardsFetchFailure {
  return err instanceof AwwwardsFetchError ? err.kind : 'refused';
}

/** Whether a card is older than the backfill window (undated cards are not). Pure. */
export function isBeforeWindow(card: Pick<AwwwardsCard, 'awardedAt'>, now: Date): boolean {
  if (!card.awardedAt) return false;
  return card.awardedAt.getTime() < now.getTime() - BACKFILL_LOOKBACK_DAYS * DAY_MS;
}

type StartResult = { kind: 'started'; jobId: string } | { kind: 'daily_limit' } | { kind: 'busy' } | { kind: 'exists' };

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Inside a start transaction: take the start lock, then check the daily limit
 * and that no generation for this site is queued or running. Null means go.
 */
async function startGuard(tx: Tx, normalizedUrl: string, since: Date): Promise<StartResult | null> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${START_LOCK_KEY}))`);
  if ((await countAutoStartedSince(AWWWARDS_SOURCE, since, tx)) >= BACKFILL_DAILY_LIMIT) {
    return { kind: 'daily_limit' };
  }
  const active = await tx
    .select({ id: generationJobs.id })
    .from(generationJobs)
    .where(and(eq(generationJobs.normalizedUrl, normalizedUrl), inArray(generationJobs.status, ['queued', 'running'])))
    .limit(1);
  return active.length > 0 ? { kind: 'busy' } : null;
}

function economyJob(url: string, normalizedUrl: string, ownerId: string, candidateId: string) {
  return {
    url,
    normalizedUrl,
    sourceType: 'url',
    status: 'queued' as const,
    currentStep: 'queued',
    userId: ownerId,
    autoPublish: true,
    // Marks the job as an economy run (generator/economy-run.ts).
    batchId: candidateId,
  };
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
  since: Date,
): Promise<StartResult> {
  const raw = cardToCandidate(card, score);
  return db.transaction(async (tx) => {
    const blocked = await startGuard(tx, screen.normalizedUrl, since);
    if (blocked) return blocked;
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
    if (!candidate) return { kind: 'exists' };
    const [job] = await tx
      .insert(generationJobs)
      .values(economyJob(card.siteUrl, screen.normalizedUrl, ownerId, candidate.id))
      .returning({ id: generationJobs.id });
    return job ? { kind: 'started', jobId: job.id } : { kind: 'exists' };
  });
}

/** Start one more generation for a winner whose last one failed on our side. */
async function requeue(run: RetryableAutoRun, ownerId: string, since: Date): Promise<StartResult> {
  return db.transaction(async (tx) => {
    const blocked = await startGuard(tx, run.normalizedUrl, since);
    if (blocked) return blocked;
    const [job] = await tx
      .insert(generationJobs)
      .values(economyJob(run.url, run.normalizedUrl, ownerId, run.candidateId))
      .returning({ id: generationJobs.id });
    return job ? { kind: 'started', jobId: job.id } : { kind: 'exists' };
  });
}

export async function runAwwwardsBackfill(now: Date = new Date()): Promise<BackfillSummary> {
  const startedAt = Date.now();
  const summary: BackfillSummary = {
    started: [],
    retried: [],
    belowMin: 0,
    pageMissing: 0,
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

  // Winners whose last run failed on our side go first, a few per run.
  const retries = await listRetryableAutoRuns(AWWWARDS_SOURCE, NOT_OUR_SIDE, MAX_RUN_ATTEMPTS, MAX_RETRIES_PER_RUN);
  for (const run of retries) {
    const result = await requeue(run, ownerId, since);
    if (result.kind === 'daily_limit') {
      remaining = 0;
      break;
    }
    if (result.kind !== 'started') continue;
    summary.retried.push({ url: run.url, attempt: run.attempts + 1, jobId: result.jobId });
    remaining -= 1;
  }
  if (remaining <= 0) {
    summary.stoppedBecause = 'daily_limit';
    return finishRun(summary);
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
        summary.stoppedBecause = listingFailureStop(failureKind(err), page);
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
        let failure: AwwwardsFetchFailure | null = null;
        try {
          score = parseAwwwardsScore(
            await fetcher.get(card.awwwardsUrl, (html) => parseAwwwardsScore(html) != null),
          );
        } catch (err) {
          failure = failureKind(err);
          console.warn(`[awwwards-backfill] score unavailable for ${card.slug}:`, safeDiagnosticErrorDetail(err));
        }
        if (failure === 'missing') {
          // Awwwards answered: the page is gone. Record it so it isn't fetched again.
          await insertDecidedCandidate({
            source: AWWWARDS_SOURCE,
            ...cardToCandidate(card, null),
            status: 'rejected',
            rejectedReason: PAGE_MISSING_REASON,
            decidedAt: now,
          });
          summary.pageMissing += 1;
          unreadableInRow = 0;
          continue;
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

        // The start re-counts under a lock, in case another run started some.
        const result = await approveAndQueue(card, score, screen, ownerId, now, since);
        if (result.kind === 'daily_limit') {
          summary.stoppedBecause = 'daily_limit';
          break pages;
        }
        // 'busy': a generation for this site is in progress; a later day decides.
        if (result.kind !== 'started') continue;
        summary.started.push({ url: card.siteUrl, score, jobId: result.jobId });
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

  return finishRun(summary);
}

/** Dispatch what the run started, record it, alert if needed, and log. */
async function finishRun(summary: BackfillSummary): Promise<BackfillSummary> {
  if (summary.started.length + summary.retried.length > 0) {
    // The rows are durable; if dispatch fails the supervisor cron starts them.
    await dispatchReady().catch((err: unknown) => {
      console.error('[awwwards-backfill] dispatch failed (supervisor will recover):', safeDiagnosticErrorDetail(err));
    });
  }
  const blocked = summary.stoppedBecause === 'awwwards_blocked';
  // Read before recordSourceRun overwrites it: two blocked runs in a row alert.
  const previousStatus = await getSourceRunStatus(AWWWARDS_SOURCE).catch(() => null);
  await recordSourceRun(AWWWARDS_SOURCE, {
    lastRunStatus: blocked ? BACKFILL_BLOCKED_STATUS : 'ok',
    itemsFound: summary.started.length + summary.belowMin + summary.screenedOut + summary.pageMissing,
    errors: blocked ? 'Awwwards pages could not be read' : null,
  }).catch(() => {
    /* best-effort bookkeeping */
  });
  const alert = backfillAlertFor(blocked ? 'blocked' : 'ok', previousStatus);
  if (alert) await sendBackfillAlert(alert);
  console.info(
    `[awwwards-backfill] started ${summary.started.length}, re-ran ${summary.retried.length}, ` +
      `below ${AWWWARDS_MIN_SCORE} ${summary.belowMin}, screened out ${summary.screenedOut}, ` +
      `page missing ${summary.pageMissing}, unreadable ${summary.unreadable}, ` +
      `${summary.awwwardsRequests} Awwwards requests${summary.viaFirecrawl ? ' (via Firecrawl)' : ''}, ` +
      `stopped: ${summary.stoppedBecause}`,
  );
  return summary;
}
