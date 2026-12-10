/**
 * Internal worker endpoint for Phase 1 of the pipeline: scrape + extract.
 *
 * Auth: assertTaskAuth handles both QStash signature (production) and
 * x-internal-task-token (local dev).
 */
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { assertTaskAuth } from '@/lib/queue';
import { runScrapeAndExtract } from '@/lib/generator/scrape-and-extract';
import { runWithWatchdog } from '@/lib/generator/worker-watchdog';
import { safeGenerationErrorDetail } from '@/lib/auth/job-access';

// Outbound HTTP (Firecrawl, Gemini) + Postgres writes: Node runtime, not edge.
export const runtime = 'nodejs';
// Pro plan + Fluid Compute (see TECH-STACK.md). The shared watchdog
// (src/lib/generator/worker-watchdog.ts) fires at 290s, leaving ~10s to mark
// the job failed and refill its batch slot before the platform kills us.
export const maxDuration = 300;

const PayloadSchema = z.object({
  jobId: z.string().uuid(),
  feedback: z.string().max(2000).optional(),
});

export async function POST(req: NextRequest) {
  let rawPayload: unknown;
  try {
    rawPayload = await assertTaskAuth(req);
  } catch (err) {
    if (err instanceof Response) return err;
    console.error('[task:scrape-and-extract] task authentication failed:', safeGenerationErrorDetail(err));
    return NextResponse.json({ error: 'internal_worker_failed' }, { status: 500 });
  }

  let parsed: z.infer<typeof PayloadSchema>;
  try {
    parsed = PayloadSchema.parse(rawPayload);
  } catch {
    return NextResponse.json({ error: 'invalid_payload' }, { status: 400 });
  }

  const outcome = await runWithWatchdog({
    tag: 'scrape-and-extract',
    jobId: parsed.jobId,
    work: () => runScrapeAndExtract(parsed),
  });
  return outcome.ok
    ? NextResponse.json({ ok: true })
    : NextResponse.json({ error: 'internal_worker_failed' }, { status: 500 });
}
