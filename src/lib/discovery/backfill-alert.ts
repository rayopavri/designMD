/**
 * Email alert for the daily Awwwards backfill.
 *
 * The backfill cron catches its own errors, so the unhandled-error alert
 * (monitoring/error-alert.ts) never sees them, and a broken backfill would
 * otherwise go unnoticed. This emails ALERT_EMAIL when:
 *   - a run fails outright (it threw), or no editor exists to own its jobs;
 *   - Awwwards pages can't be read on two runs in a row (one blocked run is
 *     normal noise; the next day retries).
 * The cron runs once a day, so there is no throttle. Off unless ALERT_EMAIL
 * and RESEND_API_KEY are set. Never throws.
 */
import { env } from '@/lib/env';
import { EMAIL_FROM, resendClient } from '@/lib/email/resend';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';

/** discovery_source_state.last_run_status of a run that failed outright. */
export const BACKFILL_ERROR_STATUS = 'error';
/** discovery_source_state.last_run_status of a run Awwwards blocked. */
export const BACKFILL_BLOCKED_STATUS = 'blocked';

export type BackfillAlert = 'failed' | 'no_editor' | 'blocked_twice';

/**
 * Whether a finished run should alert. Pure.
 * `previousStatus` is the source's last_run_status before this run wrote its own.
 */
export function backfillAlertFor(
  outcome: 'failed' | 'no_editor' | 'blocked' | 'ok',
  previousStatus: string | null,
): BackfillAlert | null {
  if (outcome === 'failed') return 'failed';
  if (outcome === 'no_editor') return 'no_editor';
  if (outcome === 'blocked' && previousStatus === BACKFILL_BLOCKED_STATUS) return 'blocked_twice';
  return null;
}

export function backfillAlertEmail(alert: BackfillAlert, detail?: string): { subject: string; text: string } {
  const what: Record<BackfillAlert, { subject: string; lines: (string | null)[] }> = {
    failed: {
      subject: 'UIUXskills: the Awwwards backfill run failed',
      lines: [
        'The daily Awwwards backfill (/api/cron/awwwards-backfill) stopped with an error,',
        'so it may have started fewer generations than its daily limit.',
        detail ? `Error: ${detail}` : null,
        '',
        'Check Vercel runtime logs for [cron:awwwards-backfill] and [awwwards-backfill] lines.',
        'Nothing is lost: the next run starts again from the newest winner.',
      ],
    },
    no_editor: {
      subject: 'UIUXskills: the Awwwards backfill has no editor to own its runs',
      lines: [
        'The daily Awwwards backfill found no user with is_editor = true, so it started nothing.',
        'Its generations are owned by the longest-standing editor. Mark an editor in /admin/users.',
      ],
    },
    blocked_twice: {
      subject: 'UIUXskills: Awwwards is blocking the backfill',
      lines: [
        'Two backfill runs in a row could not read Awwwards pages (directly or through Firecrawl).',
        'Awwwards may be blocking our requests, or its page layout may have changed so the',
        'listing or score can no longer be parsed (src/lib/discovery/sources/awwwards.ts).',
        '',
        'Check Vercel runtime logs for [awwwards-backfill] lines.',
      ],
    },
  };
  const { subject, lines } = what[alert];
  return { subject, text: lines.filter((l): l is string => l !== null).join('\n') };
}

/** Sends the alert email. Returns true when it went out. */
export async function sendBackfillAlert(alert: BackfillAlert, detail?: string): Promise<boolean> {
  const resend = resendClient();
  if (!env.ALERT_EMAIL || !resend) return false;
  try {
    const { subject, text } = backfillAlertEmail(alert, detail);
    const { error } = await resend.emails.send({ from: EMAIL_FROM, to: env.ALERT_EMAIL, subject, text });
    if (error) {
      console.error('[backfill-alert] send error:', safeDiagnosticErrorDetail(error));
      return false;
    }
    return true;
  } catch (err) {
    console.error('[backfill-alert] send threw:', safeDiagnosticErrorDetail(err));
    return false;
  }
}
