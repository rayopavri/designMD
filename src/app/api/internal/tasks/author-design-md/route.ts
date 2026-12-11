/**
 * Internal worker endpoint for Phase 2 of the pipeline: authors DESIGN.md,
 * then lints + scores. The companion worker (Phase 3) is enqueued by Phase 1
 * alongside this one and runs in parallel.
 *
 * The queue message is just { jobId }; runAuthorDesignMd hydrates brand /
 * markdown / bundleId from generation_jobs.phase_payload.
 *
 * Auth: assertTaskAuth handles both QStash signature (production) and
 * x-internal-task-token (local dev).
 */
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { readTaskRequest } from '@/lib/queue/task-request';
import { runAuthorDesignMd } from '@/lib/generator/author-design-md';
import { runWithWatchdog } from '@/lib/generator/worker-watchdog';

export const runtime = 'nodejs';
// Pro plan + Fluid Compute (see TECH-STACK.md). The shared watchdog
// (src/lib/generator/worker-watchdog.ts) fires at 290s, leaving ~10s to mark
// the job failed and refill its batch slot before the platform kills us.
export const maxDuration = 300;

const PayloadSchema = z.object({
  jobId: z.string().uuid(),
});

export async function POST(req: NextRequest) {
  const request = await readTaskRequest(req, 'author-design-md', PayloadSchema);
  if (!request.ok) return request.response;
  const parsed = request.payload;

  const outcome = await runWithWatchdog({
    tag: 'author-design-md',
    jobId: parsed.jobId,
    work: () => runAuthorDesignMd({ jobId: parsed.jobId }),
  });
  return outcome.ok
    ? NextResponse.json({ ok: true })
    : NextResponse.json({ error: 'internal_worker_failed' }, { status: 500 });
}
