/**
 * Internal worker endpoint for the discovery fetch phase (P2-1).
 *
 * Auth: assertTaskAuth handles both QStash signature (production) and
 * x-internal-task-token (local dev) — same as the generation workers.
 *
 * This only does HTTP fetches + DB writes (no AI). The Awwwards source opens
 * about ten score pages after its listing, and through the Firecrawl fallback
 * that can take two minutes, so the bound is 180s rather than 60s. It then
 * queues one discover-classify task per new candidate.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { readTaskRequest } from '@/lib/queue/task-request';
import { DISCOVERY_SOURCES, runDiscoverFetch } from '@/lib/discovery/run-fetch';
import { enqueueClassify } from '@/lib/discovery/run-classify';
import { safeGenerationErrorDetail } from '@/lib/auth/job-access';

export const runtime = 'nodejs';
export const maxDuration = 180;

const PayloadSchema = z.object({
  source: z.enum([...DISCOVERY_SOURCES] as [string, ...string[]]),
  limit: z.number().int().min(1).max(100).optional(),
});

export async function POST(req: NextRequest) {
  const request = await readTaskRequest(req, 'discover-fetch', PayloadSchema);
  if (!request.ok) return request.response;
  const parsed = request.payload;

  try {
    const summary = await runDiscoverFetch({
      source: parsed.source as (typeof DISCOVERY_SOURCES)[number],
      limit: parsed.limit,
    });
    // Classification runs as its own per-candidate tasks. A failure to queue
    // them is not fatal: the next discovery run re-queues the backlog.
    let classifyQueued = 0;
    try {
      classifyQueued = await enqueueClassify(summary.insertedIds);
    } catch (err) {
      console.error('[task:discover-fetch] queueing classification failed:', safeGenerationErrorDetail(err));
    }
    return NextResponse.json({
      ok: true,
      summary: { ...summary, insertedIds: undefined, classifyQueued },
    });
  } catch (err) {
    console.error('[task:discover-fetch] uncaught:', safeGenerationErrorDetail(err));
    return NextResponse.json({ error: 'internal_worker_failed' }, { status: 500 });
  }
}
