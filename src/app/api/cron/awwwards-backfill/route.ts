/**
 * Daily Awwwards backfill cron.
 *
 * vercel.json runs it once a day. It starts at most 10 generations per UTC day
 * of Awwwards Sites of the Day from the past year that score 7.40 / 10 or
 * more; see runAwwwardsBackfill. A failed run emails ALERT_EMAIL
 * (discovery/backfill-alert.ts).
 *
 * Auth: `Authorization: Bearer <CRON_SECRET>` (Vercel cron sends it). In local
 * development the internal task token also works.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { env } from '@/lib/env';
import { AWWWARDS_SOURCE, runAwwwardsBackfill } from '@/lib/discovery/awwwards-backfill';
import { BACKFILL_ERROR_STATUS, sendBackfillAlert } from '@/lib/discovery/backfill-alert';
import { recordSourceRun } from '@/lib/db/queries/discovery';
import { isCronAuthorized } from '@/lib/security/cron-auth';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';

export const runtime = 'nodejs';
// Awwwards pages are fetched one at a time, 3s apart; the run stops itself
// after about 230s.
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  if (
    !isCronAuthorized(req, {
      cronSecret: env.CRON_SECRET,
      internalTaskToken: env.INTERNAL_TASK_TOKEN,
      allowInternalDevFallback: true,
      nodeEnv: env.NODE_ENV,
    })
  ) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const summary = await runAwwwardsBackfill();
    return NextResponse.json({ ok: true, ...summary });
  } catch (err) {
    const detail = safeDiagnosticErrorDetail(err);
    console.error('[cron:awwwards-backfill] failed:', detail);
    await recordSourceRun(AWWWARDS_SOURCE, {
      lastRunStatus: BACKFILL_ERROR_STATUS,
      itemsFound: 0,
      errors: 'Backfill run failed',
    }).catch(() => {
      /* best-effort bookkeeping */
    });
    await sendBackfillAlert('failed', detail);
    return NextResponse.json({ error: 'cron_awwwards_backfill_failed' }, { status: 500 });
  }
}
