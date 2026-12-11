/**
 * Emails ALERT_EMAIL when the server hits an unhandled error (called from
 * `src/instrumentation.ts` onRequestError).
 *
 * Deliberately independent of the database: this is how you hear about the
 * database (or anything else) being down. It needs only Resend, and uses
 * Upstash Redis to send at most one email per ERROR_ALERT_WINDOW_S across all
 * server instances. If Redis is unreachable it falls back to a per-instance
 * throttle, so an outage still produces an email rather than none.
 *
 * Never throws: a failing alert must not turn into a second error.
 */
import { Redis } from '@upstash/redis';
import { Resend } from 'resend';

const ERROR_ALERT_WINDOW_S = 15 * 60;
const LOCK_KEY = 'alert:server-error';

// Per-instance fallback when Redis is unavailable.
let lastLocalAlertAt = 0;

export interface ErrorAlertInput {
  message: string;
  digest?: string;
  path: string;
  method: string;
  routePath?: string;
  routeType?: string;
}

async function claimAlertSlot(now: number): Promise<boolean> {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) {
    try {
      const redis = new Redis({ url, token });
      const locked = await redis.set(LOCK_KEY, now, { nx: true, ex: ERROR_ALERT_WINDOW_S });
      return Boolean(locked);
    } catch {
      // Fall through to the local throttle.
    }
  }
  if (now - lastLocalAlertAt < ERROR_ALERT_WINDOW_S * 1000) return false;
  lastLocalAlertAt = now;
  return true;
}

/** Strips the query string, which may hold tokens or personal data. */
export function alertPath(path: string): string {
  const q = path.indexOf('?');
  return (q === -1 ? path : path.slice(0, q)).slice(0, 300);
}

export function errorAlertText(input: ErrorAlertInput): string {
  return [
    'An unhandled server error happened on uiuxskills.com.',
    '',
    `Route: ${input.method} ${alertPath(input.path)}`,
    input.routePath ? `Route file: ${input.routePath} (${input.routeType ?? 'unknown'})` : null,
    `Error: ${input.message.slice(0, 500)}`,
    input.digest ? `Digest: ${input.digest}` : null,
    '',
    'Check Vercel runtime logs (Logs or Observability) around this time for the full stack.',
    `You get at most one of these emails every ${ERROR_ALERT_WINDOW_S / 60} minutes, so more errors may have followed.`,
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
}

export async function sendErrorAlert(input: ErrorAlertInput): Promise<boolean> {
  try {
    const to = process.env.ALERT_EMAIL;
    const apiKey = process.env.RESEND_API_KEY;
    if (!to || !apiKey || process.env.NODE_ENV !== 'production') return false;
    if (!(await claimAlertSlot(Date.now()))) return false;
    const from = process.env.EMAIL_FROM || 'UIUXskills <hello@uiuxskills.com>';
    await new Resend(apiKey).emails.send({
      from,
      to,
      subject: `UIUXskills: server error on ${alertPath(input.path)}`.slice(0, 150),
      text: errorAlertText(input),
    });
    return true;
  } catch (err) {
    console.error('[error-alert] could not send alert:', err instanceof Error ? err.message : String(err));
    return false;
  }
}
