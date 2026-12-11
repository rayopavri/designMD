/**
 * "Generations are failing" alert.
 *
 * Every failure in the pipeline is only a log line, so an outage (Firecrawl,
 * Gemini, Anthropic, the queue) would only be noticed when users complain.
 * The 5-minute cleanup cron calls this: when, over the last hour, at least
 * ALERT_MIN_FAILURES runs failed on our side and they are at least half of all
 * runs, it emails ALERT_EMAIL. At most one email per hour (Redis lock).
 * Off unless ALERT_EMAIL, RESEND_API_KEY and Upstash Redis are all set.
 */
import { Redis } from '@upstash/redis';
import { sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { env } from '@/lib/env';
import { EMAIL_FROM, resendClient } from '@/lib/email/resend';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';

const ALERT_MIN_FAILURES = 5;
const ALERT_MIN_SHARE = 0.5;
const ALERT_LOCK_KEY = 'alert:generation-failures';
const ALERT_LOCK_SECONDS = 60 * 60;

// Failures caused by the website or the input, not by us: they don't count.
const NOT_OUR_SIDE = [
  'scraping-blocked',
  'scraping-unsupported',
  'scraping-not-found',
  'scraping-site-down',
  'extracting-sparse',
  'persisting-duplicate',
];

export interface FailureStats {
  total: number;
  ourSideFailures: number;
  topSteps: Array<{ step: string; count: number }>;
}

/** Whether these stats are bad enough to alert on. */
export function shouldAlert(stats: Pick<FailureStats, 'total' | 'ourSideFailures'>): boolean {
  return stats.ourSideFailures >= ALERT_MIN_FAILURES && stats.ourSideFailures >= stats.total * ALERT_MIN_SHARE;
}

async function lastHourStats(): Promise<FailureStats> {
  const notOurSide = sql.join(NOT_OUR_SIDE.map((s) => sql`${s}`), sql`, `);
  const rows = (await db.execute(sql`
    SELECT
      count(*)::int AS total,
      count(*) FILTER (WHERE status = 'failed' AND coalesce(error_step, '') NOT IN (${notOurSide}))::int AS failed
    FROM generation_jobs
    WHERE created_at > now() - interval '1 hour'
  `)) as unknown as Array<{ total: number; failed: number }>;
  const steps = (await db.execute(sql`
    SELECT coalesce(error_step, 'unknown') AS step, count(*)::int AS count
    FROM generation_jobs
    WHERE created_at > now() - interval '1 hour'
      AND status = 'failed'
      AND coalesce(error_step, '') NOT IN (${notOurSide})
    GROUP BY 1 ORDER BY 2 DESC LIMIT 5
  `)) as unknown as Array<{ step: string; count: number }>;
  return { total: rows[0]?.total ?? 0, ourSideFailures: rows[0]?.failed ?? 0, topSteps: [...steps] };
}

/** Sends the alert if needed. Returns true when an email went out. */
export async function checkGenerationFailures(): Promise<boolean> {
  const resend = resendClient();
  if (!env.ALERT_EMAIL || !resend || !env.UPSTASH_REDIS_REST_URL || !env.UPSTASH_REDIS_REST_TOKEN) return false;
  try {
    const stats = await lastHourStats();
    if (!shouldAlert(stats)) return false;
    const redis = new Redis({ url: env.UPSTASH_REDIS_REST_URL, token: env.UPSTASH_REDIS_REST_TOKEN });
    const locked = await redis.set(ALERT_LOCK_KEY, Date.now(), { nx: true, ex: ALERT_LOCK_SECONDS });
    if (!locked) return false;
    const steps = stats.topSteps.map((s) => `  ${s.step}: ${s.count}`).join('\n');
    await resend.emails.send({
      from: EMAIL_FROM,
      to: env.ALERT_EMAIL,
      subject: `UIUXskills: ${stats.ourSideFailures} of ${stats.total} generations failed in the last hour`,
      text: [
        `${stats.ourSideFailures} of ${stats.total} generations in the last hour failed on our side`,
        '(website blocks, missing pages and sparse pages are not counted).',
        '',
        'Most common failing steps:',
        steps || '  (none recorded)',
        '',
        'Check Vercel runtime logs for the scrape-and-extract and author-design-md workers,',
        'and the Firecrawl, Gemini, Anthropic and QStash dashboards.',
        'You will get at most one of these emails an hour.',
      ].join('\n'),
    });
    return true;
  } catch (err) {
    console.error('[failure-alert] check failed:', safeDiagnosticErrorDetail(err));
    return false;
  }
}

// ─── Daily volume alert ───────────────────────────────────────────────────
// The site-wide daily cap (GENERATION_DAILY_CAP) bounds spend; this tells you
// before it bites, so a spike from abuse or a sudden traffic wave is noticed
// the same day. At most one email per UTC day.
const VOLUME_ALERT_SHARE = 0.8;

/** Whether today's run count is high enough to warn about. */
export function shouldAlertVolume(runsToday: number, cap: number): boolean {
  return runsToday >= Math.ceil(cap * VOLUME_ALERT_SHARE);
}

/** Sends the daily-volume warning if needed. Returns true when an email went out. */
export async function checkDailyVolume(): Promise<boolean> {
  const resend = resendClient();
  if (!env.ALERT_EMAIL || !resend || !env.UPSTASH_REDIS_REST_URL || !env.UPSTASH_REDIS_REST_TOKEN) return false;
  try {
    const { runsStartedToday } = await import('@/lib/rate-limit');
    const runs = await runsStartedToday();
    const cap = env.GENERATION_DAILY_CAP;
    if (!shouldAlertVolume(runs, cap)) return false;
    const redis = new Redis({ url: env.UPSTASH_REDIS_REST_URL, token: env.UPSTASH_REDIS_REST_TOKEN });
    const day = new Date().toISOString().slice(0, 10);
    const locked = await redis.set(`alert:daily-volume:${day}`, Date.now(), { nx: true, ex: 2 * 24 * 60 * 60 });
    if (!locked) return false;
    await resend.emails.send({
      from: EMAIL_FROM,
      to: env.ALERT_EMAIL,
      subject: `UIUXskills: ${runs} of today's ${cap} generations used`,
      text: [
        `${runs} generations have started today (UTC), out of a daily cap of ${cap}.`,
        'When the cap is reached, new runs are refused until midnight UTC (editors are not affected).',
        '',
        'If this is unexpected, check Vercel logs for unusual traffic. To stop all new runs at once,',
        'set GENERATION_DISABLED=true in Vercel and redeploy. To allow more, raise GENERATION_DAILY_CAP.',
        'You will get at most one of these emails a day.',
      ].join('\n'),
    });
    return true;
  } catch (err) {
    console.error('[failure-alert] volume check failed:', safeDiagnosticErrorDetail(err));
    return false;
  }
}
