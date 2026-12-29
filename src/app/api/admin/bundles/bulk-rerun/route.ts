/**
 * POST /api/admin/bundles/bulk-rerun
 *
 * Editor-only. Re-runs the generation pipeline for up to 50 chosen bundles,
 * staggered through QStash's per-message `delay` so we don't burst upstream
 * APIs (Firecrawl, Gemini, Anthropic) or Vercel's concurrency limits.
 *
 * Body (JSON): { slugs: string[] }  (1–50)
 *
 * Each bundle goes through the same startRerun() as the single re-run
 * (/api/admin/bundles/[slug]/rerun-pipeline): same skip rules (no source URL,
 * upload-only, a live run already going), dead runs superseded, and a failed
 * enqueue marks its job failed. Safe to call again with the same slugs.
 *
 * Bundles past today's share of the QStash message quota are skipped as
 * `dailyLimit` (queue/daily-budget.ts); send them again after midnight UTC.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { inArray } from 'drizzle-orm';
import { requireEditor } from '@/lib/auth/session';
import { db } from '@/lib/db/client';
import { bundles } from '@/lib/db/schema';
import { startRerun } from '@/lib/generator/start-rerun';
import { bulkRunSlotsToday } from '@/lib/queue/daily-budget';

export const runtime = 'nodejs';
export const maxDuration = 60;

const MAX_BATCH = 50;
const STAGGER_SECONDS = 20;
const ENQUEUE_CONCURRENCY = 6;

const BodySchema = z.object({
  slugs: z.array(z.string().min(1).max(120)).min(1).max(MAX_BATCH),
});

type SkipReason = 'noSourceUrl' | 'alreadyInFlight' | 'notFound' | 'queueFailed' | 'dailyLimit';
type Outcome =
  | { slug: string; status: 'enqueued'; jobId: string; bundleId: string; delaySeconds: number }
  | { slug: string; status: 'skipped'; reason: SkipReason };

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, idx: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx]!, idx);
    }
  });
  await Promise.all(workers);
  return results;
}

export async function POST(req: NextRequest) {
  let editor;
  try {
    editor = await requireEditor();
  } catch (res) {
    if (res instanceof Response) return res;
    throw res;
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid body', details: parsed.error.flatten() }, { status: 400 });
  }
  const slugs = [...new Set(parsed.data.slugs)];

  const rows = await db
    .select({
      id: bundles.id,
      slug: bundles.slug,
      sourceUrl: bundles.sourceUrl,
      sourceUrlNormalized: bundles.sourceUrlNormalized,
      sourceImagePath: bundles.sourceImagePath,
      title: bundles.title,
    })
    .from(bundles)
    .where(inArray(bundles.slug, slugs));
  const found = new Set(rows.map((r) => r.slug));

  const slots = await bulkRunSlotsToday();
  const withinBudget = rows.slice(0, slots);

  // Stagger by position so the delays spread the work out.
  const outcomes: Outcome[] = await runWithConcurrency(withinBudget, ENQUEUE_CONCURRENCY, async (bundle, idx) => {
    const delaySeconds = idx * STAGGER_SECONDS;
    const started = await startRerun({ bundle, editorId: editor.id, delaySeconds, tag: 'admin bulk rerun' });
    if (started.ok) {
      return { slug: bundle.slug, status: 'enqueued', jobId: started.jobId, bundleId: bundle.id, delaySeconds };
    }
    const reason: SkipReason =
      started.reason === 'no_source'
        ? 'noSourceUrl'
        : started.reason === 'in_flight'
          ? 'alreadyInFlight'
          : 'queueFailed';
    return { slug: bundle.slug, status: 'skipped', reason };
  });
  for (const bundle of rows.slice(slots)) {
    outcomes.push({ slug: bundle.slug, status: 'skipped', reason: 'dailyLimit' });
  }
  for (const slug of slugs) {
    if (!found.has(slug)) outcomes.push({ slug, status: 'skipped', reason: 'notFound' });
  }

  const jobIds = outcomes
    .filter((o): o is Extract<Outcome, { status: 'enqueued' }> => o.status === 'enqueued')
    .map((o) => o.jobId);
  const count = (reason: SkipReason) =>
    outcomes.filter((o) => o.status === 'skipped' && o.reason === reason).length;

  return NextResponse.json({
    ok: true,
    enqueued: jobIds.length,
    skipped: {
      noSourceUrl: count('noSourceUrl'),
      alreadyInFlight: count('alreadyInFlight'),
      notFound: count('notFound'),
      queueFailed: count('queueFailed'),
      dailyLimit: count('dailyLimit'),
    },
    jobIds,
    etaSeconds: jobIds.length > 0 ? (jobIds.length - 1) * STAGGER_SECONDS + 60 : 0,
    outcomes,
  });
}
