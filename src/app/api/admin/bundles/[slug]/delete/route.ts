/**
 * POST /api/admin/bundles/[slug]/delete
 *
 * Editor-only. **Permanent** hard delete — the bundle row and all of its
 * foreign-key fan-out (votes, collection items, job references, request
 * references, discovery-candidate references) are erased. The screenshot
 * blob in Vercel Blob is best-effort deleted too.
 *
 * Use Archive for soft delete; this endpoint is only for spam, accidental
 * generations, takedowns, and similar one-way removals.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { bundles } from '@/lib/db/schema';
import { bundlesWithLiveRun, hardDeleteBundles } from '@/lib/db/queries/hard-delete';
import { deleteScreenshots } from '@/lib/storage/screenshots';
import { requireEditor } from '@/lib/auth/session';
import { refreshAfterBundleChange } from '@/lib/generator/revalidate-bundle';

export const runtime = 'nodejs';

interface RouteContext {
  params: Promise<{ slug: string }>;
}

export async function POST(_req: NextRequest, ctx: RouteContext) {
  try {
    await requireEditor();
  } catch (res) {
    if (res instanceof Response) return res;
    throw res;
  }

  const { slug } = await ctx.params;

  const [bundle] = await db
    .select({ id: bundles.id })
    .from(bundles)
    .where(eq(bundles.slug, slug))
    .limit(1);

  if (!bundle) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  // A run still writing to it would hit a missing row: stop it first.
  if ((await bundlesWithLiveRun([bundle.id])).size > 0) {
    return NextResponse.json(
      { error: 'in_progress', message: 'A run is still updating this design skill. Try again when it ends.' },
      { status: 409 },
    );
  }

  const deleted = await hardDeleteBundles([bundle.id]);
  await deleteScreenshots(deleted);

  refreshAfterBundleChange([slug]);
  return NextResponse.json({ ok: true });
}
