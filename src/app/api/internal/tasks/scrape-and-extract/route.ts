/**
 * Internal worker endpoint for Phase 1 of the pipeline: scrape + extract.
 *
 * Auth: assertTaskAuth handles both QStash signature (production) and
 * x-internal-task-token (local dev).
 */
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { readTaskRequest } from '@/lib/queue/task-request';
import { runScrapeAndExtract } from '@/lib/generator/scrape-and-extract';
import { runWithWatchdog } from '@/lib/generator/worker-watchdog';

// Outbound HTTP (Firecrawl, Gemini) + Postgres writes: Node runtime, not edge.
export const runtime = 'nodejs';
// Pro plan + Fluid Compute (see TECH-STACK.md). The shared watchdog
// (src/lib/generator/worker-watchdog.ts) fires at 290s, leaving ~10s to mark
// the job failed and refill its batch slot before the platform kills us.
export const maxDuration = 300;

const PayloadSchema = z.object({
  jobId: z.string().uuid(),
  feedback: z.string().max(2000).optional(),
  live: z.boolean().optional(),
});

export async function POST(req: NextRequest) {
  const request = await readTaskRequest(req, 'scrape-and-extract', PayloadSchema);
  if (!request.ok) return request.response;
  const parsed = request.payload;

  const outcome = await runWithWatchdog({
    tag: 'scrape-and-extract',
    jobId: parsed.jobId,
    work: () => runScrapeAndExtract(parsed),
  });
  return outcome.ok
    ? NextResponse.json({ ok: true })
    : NextResponse.json({ error: 'internal_worker_failed' }, { status: 500 });
}
