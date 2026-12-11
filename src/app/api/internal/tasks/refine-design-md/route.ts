/**
 * Internal worker endpoint for the background quality loop: rewrites the weak
 * sections of a finished DESIGN.md with Gemini until the Jev quality score
 * stops improving (src/lib/generator/refine-design-md.ts). Enqueued by
 * author-design-md after the job has completed, so the user never waits on it.
 *
 * Auth: assertTaskAuth handles both QStash signature (production) and
 * x-internal-task-token (local dev).
 */
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { readTaskRequest } from '@/lib/queue/task-request';
import { runRefineDesignMdSafely } from '@/lib/generator/refine-design-md';
import { runWithWatchdog } from '@/lib/generator/worker-watchdog';

export const runtime = 'nodejs';
// The loop stops starting rounds at 240s; the shared watchdog fires at 290s.
// The job is already completed, so the watchdog's cleanup is a no-op here.
export const maxDuration = 300;

const PayloadSchema = z.object({
  jobId: z.string().uuid(),
  bundleId: z.string().uuid(),
  publishIfPasses: z.boolean().default(false),
});

export async function POST(req: NextRequest) {
  const request = await readTaskRequest(req, 'refine-design-md', PayloadSchema);
  if (!request.ok) return request.response;
  const parsed = request.payload;

  const outcome = await runWithWatchdog({
    tag: 'refine-design-md',
    jobId: parsed.jobId,
    work: () => runRefineDesignMdSafely(parsed),
  });
  // Always 200 once handled: a retry would re-run Gemini on a version that
  // is either already improved or deliberately kept.
  return outcome.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ ok: false, watchdog: outcome.watchdogFired });
}
