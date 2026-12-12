/**
 * POST /api/admin/discovery/run
 *
 * Editor-only. Starts a discovery run now (fetch every source, classify), the
 * same as the weekly cron but without the editor summary email.
 */
import { NextResponse } from 'next/server';
import { requireEditor } from '@/lib/auth/session';
import { startDiscoveryRun } from '@/lib/discovery/run-discovery';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST() {
  try {
    await requireEditor();
  } catch (res) {
    if (res instanceof Response) return res;
    throw res;
  }

  try {
    const summary = await startDiscoveryRun({ sendSummary: false });
    return NextResponse.json({ ok: true, ...summary });
  } catch (err) {
    console.error('[admin/discovery/run] failed:', safeDiagnosticErrorDetail(err));
    return NextResponse.json({ error: 'Could not start discovery. Try again.' }, { status: 500 });
  }
}
