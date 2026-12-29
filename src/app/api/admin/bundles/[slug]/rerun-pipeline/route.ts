/**
 * POST /api/admin/bundles/[slug]/rerun-pipeline
 *
 * Editor-only. Re-runs the FULL generation pipeline against the bundle's
 * existing source URL (or, for upload-mode skills, the kept original image) and overwrites system-managed fields in place.
 * Preserves editor-managed fields (title, description, license,
 * attribution, featured/curated, primaryCategoryId), the slug, votes,
 * and the bundle's status.
 *
 * Rejects with 409 if:
 *   - the bundle has neither a source URL nor a kept original upload
 *   - a re-run is already in flight for this bundle
 *
 * Creates a new generation_jobs row with targetBundleId set and
 * enqueues it via QStash (shared with bulk re-run: startRerun). The worker (scrape-and-extract.ts) branches
 * on targetBundleId to UPDATE the existing row instead of INSERTing.
 */
import { startRerun } from '@/lib/generator/start-rerun';
import { NextResponse, type NextRequest } from 'next/server';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db/client';
import { bundles } from '@/lib/db/schema';
import { requireEditor } from '@/lib/auth/session';

export const runtime = 'nodejs';

interface RouteContext {
  params: Promise<{ slug: string }>;
}

const Body = z.object({
  feedback: z.string().trim().max(2000).optional(),
  /** Set after a Re-capture: screenshot the site in a live browser session. */
  live: z.boolean().optional(),
});

export async function POST(req: NextRequest, ctx: RouteContext) {
  let editor;
  try {
    editor = await requireEditor();
  } catch (res) {
    if (res instanceof Response) return res;
    throw res;
  }

  const { slug } = await ctx.params;

  // Optional editor feedback ("the colors are wrong"), threaded into the
  // re-run's Gemini extraction + DESIGN.md authoring. Payload-only — not
  // persisted. Empty/blank normalizes to undefined so a blank box behaves
  // exactly like a standard re-run.
  let feedback: string | undefined;
  let live = false;
  try {
    const parsedBody = Body.parse(await req.json().catch(() => ({})));
    feedback = parsedBody.feedback || undefined;
    live = parsedBody.live ?? false;
  } catch {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
  }

  const [bundle] = await db
    .select({
      id: bundles.id,
      sourceUrl: bundles.sourceUrl,
      sourceUrlNormalized: bundles.sourceUrlNormalized,
      sourceImagePath: bundles.sourceImagePath,
      title: bundles.title,
    })
    .from(bundles)
    .where(eq(bundles.slug, slug))
    .limit(1);

  if (!bundle) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  const started = await startRerun({ bundle, editorId: editor.id, feedback, live, tag: 'admin rerun' });
  if (!started.ok) {
    switch (started.reason) {
      case 'no_source':
        return NextResponse.json(
          {
            error:
              'Nothing to re-run from: no source URL, and this DESIGN.md was made from an upload before uploaded images were kept.',
          },
          { status: 409 },
        );
      case 'source_unavailable':
        return NextResponse.json(
          { error: 'The original uploaded image could not be loaded. Try again in a moment.' },
          { status: 502 },
        );
      case 'in_flight':
        return NextResponse.json(
          { error: 'A run is already in flight for this bundle.', jobId: started.jobId },
          { status: 409 },
        );
      case 'create_failed':
        return NextResponse.json({ error: 'Failed to create job' }, { status: 500 });
      case 'queue_failed':
        return NextResponse.json({ error: 'Failed to enqueue pipeline task' }, { status: 502 });
    }
  }

  return NextResponse.json({ ok: true, jobId: started.jobId, bundleId: bundle.id });
}
