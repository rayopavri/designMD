/**
 * Keeps bulk re-runs from spending the whole daily QStash message quota.
 *
 * QStash refuses every publish once the plan's daily messages are used, until
 * midnight UTC: visitors can't generate, and runs already under way fail after
 * their scrape and extraction were paid for. Bulk re-runs are the one path
 * that can start hundreds of runs at once, so they stop at a share of the
 * quota and leave the rest for everyone else.
 *
 * Usage is estimated from today's job rows: QStash's own count isn't exposed
 * when publishing.
 */
import { gte, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { generationJobs } from '@/lib/db/schema';
import { env } from '@/lib/env';

/** scrape-and-extract, author-design-md, generate-companion, capture-screenshot, refine-design-md. */
export const MESSAGES_PER_RUN = 5;
const BULK_SHARE_PERCENT = 70;

/** How many more bulk runs fit today, given the runs already created today. */
export function bulkRunSlots(runsToday: number, dailyMessages: number): number {
  const bulkMessages = (dailyMessages * BULK_SHARE_PERCENT) / 100;
  return Math.max(0, Math.floor(bulkMessages / MESSAGES_PER_RUN) - runsToday);
}

/** Bulk run slots left today (UTC, when the QStash quota resets). */
export async function bulkRunSlotsToday(now: Date = new Date()): Promise<number> {
  const dayStart = new Date(now);
  dayStart.setUTCHours(0, 0, 0, 0);
  const [row] = await db
    .select({ runs: sql<number>`count(*)::int` })
    .from(generationJobs)
    .where(gte(generationJobs.createdAt, dayStart));
  return bulkRunSlots(row?.runs ?? 0, env.QSTASH_DAILY_MESSAGES);
}
