/**
 * One discovery run (P2-3), started weekly by the /api/cron/discover cron or
 * by an editor from /admin/discovery.
 *
 *   1. Email editors a summary of what the previous run found (B-5), before
 *      this run adds more, so it describes a week that has finished
 *      classifying.
 *   2. Queue one discover-fetch task per source, spaced out. Each fetch
 *      queues a discover-classify task per new candidate.
 *   3. Re-queue recent candidates still unclassified (lost messages, earlier
 *      failures), so the DB, not the queue, decides what is pending.
 *
 * Only enqueues and reads, so it fits comfortably in a 60s function.
 */
import { enqueueTask } from '@/lib/queue';
import {
  discoveryStatsSince,
  listCandidatesForReview,
  listEditorEmails,
} from '@/lib/db/queries/discovery';
import { env } from '@/lib/env';
import { sendEmail, type SendResult } from '@/lib/email/send';
import { discoverySummaryEmail, type DiscoverySummaryItem } from '@/lib/email/templates';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';
import { DISCOVERY_SOURCES } from './run-fetch';
import { reconcileClassifyBacklog } from './run-classify';

const FETCH_LIMIT_PER_SOURCE = 30;
const FETCH_STAGGER_SECONDS = 20;
const SUMMARY_TOP = 5;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export interface DiscoveryRunSummary {
  fetchesQueued: number;
  classifyBacklogQueued: number;
  summaryEmail: SendResult | 'skipped' | 'nothing_to_report';
}

function titleOf(rawContent: string | null): string | null {
  if (!rawContent) return null;
  try {
    const title = (JSON.parse(rawContent) as { title?: unknown }).title;
    return typeof title === 'string' ? title.slice(0, 120) : null;
  } catch {
    return null;
  }
}

async function sendWeeklySummary(): Promise<DiscoveryRunSummary['summaryEmail']> {
  const stats = await discoveryStatsSince(new Date(Date.now() - WEEK_MS));
  if (stats.newSince === 0 && stats.awaitingReview === 0) return 'nothing_to_report';
  const editors = await listEditorEmails();
  if (editors.length === 0) return 'skipped';
  const top: DiscoverySummaryItem[] = (await listCandidatesForReview('classified', SUMMARY_TOP)).map((c) => ({
    url: c.sourceUrl,
    title: titleOf(c.rawContent),
    source: c.source,
    compositeScore: c.compositeScore,
    suggestedCategory: c.suggestedCategory,
  }));
  const appUrl = env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, '');
  return sendEmail(
    editors,
    discoverySummaryEmail({
      awaitingReview: stats.awaitingReview,
      newThisWeek: stats.newSince,
      rejectedThisWeek: stats.rejectedSince,
      top,
      reviewUrl: `${appUrl}/admin/discovery`,
    }),
    'discovery-summary',
  );
}

export async function startDiscoveryRun(opts: { sendSummary: boolean }): Promise<DiscoveryRunSummary> {
  let summaryEmail: DiscoveryRunSummary['summaryEmail'] = 'skipped';
  if (opts.sendSummary) {
    summaryEmail = await sendWeeklySummary().catch((err: unknown) => {
      console.error('[discovery] weekly summary failed:', safeDiagnosticErrorDetail(err));
      return 'failed' as const;
    });
  }

  let fetchesQueued = 0;
  for (const [i, source] of DISCOVERY_SOURCES.entries()) {
    await enqueueTask(
      'discover-fetch',
      { source, limit: FETCH_LIMIT_PER_SOURCE },
      { delaySeconds: i * FETCH_STAGGER_SECONDS },
    );
    fetchesQueued += 1;
  }

  const classifyBacklogQueued = await reconcileClassifyBacklog();
  return { fetchesQueued, classifyBacklogQueued, summaryEmail };
}
