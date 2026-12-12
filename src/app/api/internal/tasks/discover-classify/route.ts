/**
 * Internal worker for the discovery classifier (P2-2): one Claude Haiku call
 * for one candidate, identified by id and read from the DB.
 *
 * Auth: readTaskRequest checks the QStash signature (production) or the
 * internal task token (local dev), like every other worker.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { readTaskRequest } from '@/lib/queue/task-request';
import { runClassify } from '@/lib/discovery/run-classify';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';

export const runtime = 'nodejs';
export const maxDuration = 60;

const PayloadSchema = z.object({ candidateId: z.string().uuid() });

export async function POST(req: NextRequest) {
  const request = await readTaskRequest(req, 'discover-classify', PayloadSchema);
  if (!request.ok) return request.response;

  try {
    const outcome = await runClassify(request.payload.candidateId);
    return NextResponse.json({ ok: true, outcome });
  } catch (err) {
    // 500 lets QStash retry once; the next discovery run re-queues anything
    // still unclassified.
    console.error('[task:discover-classify] failed:', safeDiagnosticErrorDetail(err));
    return NextResponse.json({ error: 'internal_worker_failed' }, { status: 500 });
  }
}
