/**
 * Daily Awwwards backfill cron.
 *
 * vercel.json runs it once a day. Each run starts at most 10 generations of
 * Awwwards Sites of the Day from the past year that score 7.40 / 10 or more;
 * see runAwwwardsBackfill.
 *
 * Auth: `Authorization: Bearer <CRON_SECRET>` (Vercel cron sends it). In local
 * development the internal task token also works.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { env } from '@/lib/env';
import { runAwwwardsBackfill } from '@/lib/discovery/awwwards-backfill';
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
    console.error('[cron:awwwards-backfill] failed:', safeDiagnosticErrorDetail(err));
    return NextResponse.json({ error: 'cron_awwwards_backfill_failed' }, { status: 500 });
  }
}
