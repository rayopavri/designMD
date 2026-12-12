/**
 * Weekly discovery cron (P2-3).
 *
 * vercel.json runs it every Monday. It emails editors last week's summary,
 * queues a fetch per discovery source, and re-queues unclassified candidates;
 * see startDiscoveryRun. Editors can also start a run from /admin/discovery.
 *
 * Auth: `Authorization: Bearer <CRON_SECRET>` (Vercel cron sends it). In local
 * development the internal task token also works.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { env } from '@/lib/env';
import { startDiscoveryRun } from '@/lib/discovery/run-discovery';
import { isCronAuthorized } from '@/lib/security/cron-auth';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';

export const runtime = 'nodejs';
export const maxDuration = 60;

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
    const summary = await startDiscoveryRun({ sendSummary: true });
    return NextResponse.json({ ok: true, ...summary });
  } catch (err) {
    console.error('[cron:discover] failed:', safeDiagnosticErrorDetail(err));
    return NextResponse.json({ error: 'cron_discover_failed' }, { status: 500 });
  }
}
