/**
 * POST /api/admin/bundles/bulk-delete
 *
 * Editor-only. Permanently deletes up to 50 bundles by slug, in one
 * transaction (hardDeleteBundles), plus their stored screenshots. Bundles a
 * run is still updating are skipped and listed in `inProgress`.
 *
 * Body: { slugs: string[] }   (1–50 items, each 1–120 chars)
 *
 * Response: { ok: true, deleted: number, notFound: string[], inProgress: string[] }
 */
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { inArray } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { bundles } from '@/lib/db/schema';
import { bundlesWithLiveRun, hardDeleteBundles } from '@/lib/db/queries/hard-delete';
import { deleteScreenshots } from '@/lib/storage/screenshots';
import { requireEditor } from '@/lib/auth/session';
import { refreshAfterBundleChange } from '@/lib/generator/revalidate-bundle';

export const runtime = 'nodejs';

const BodySchema = z.object({
  slugs: z
    .array(z.string().min(1).max(120))
    .min(1, 'Provide at least one slug.')
    .max(50, 'Maximum 50 slugs per request.'),
});

export async function POST(req: NextRequest) {
  try {
    await requireEditor();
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
    return NextResponse.json(
      { error: 'Invalid body', details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const { slugs } = parsed.data;

  // Resolve slugs → IDs, surface any not found.
  const found = await db
    .select({ id: bundles.id, slug: bundles.slug })
    .from(bundles)
    .where(inArray(bundles.slug, slugs));

  const foundSlugs = new Set(found.map((r) => r.slug));
  const notFound = slugs.filter((s) => !foundSlugs.has(s));

  if (found.length === 0) {
    return NextResponse.json({ ok: true, deleted: 0, notFound });
  }

  // Skip any a run is still writing to; report them back.
  const live = await bundlesWithLiveRun(found.map((r) => r.id));
  const inProgress = found.filter((r) => live.has(r.id)).map((r) => r.slug);
  const deleted = await hardDeleteBundles(found.filter((r) => !live.has(r.id)).map((r) => r.id));
  await deleteScreenshots(deleted);

  refreshAfterBundleChange(deleted.map((r) => r.slug));

  return NextResponse.json({ ok: true, deleted: deleted.length, notFound, inProgress });
}
