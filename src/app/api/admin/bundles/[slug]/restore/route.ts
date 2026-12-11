/**
 * POST /api/admin/bundles/[slug]/restore
 *
 * Editor-only. Restores an archived/rejected/personal bundle by moving
 * it back to a chosen target status. Defaults to 'published'.
 *
 * Body: {
 *   targetStatus?: 'published' | 'pending_review',
 *   reviewNotes?: string,
 * }
 *
 * Note: promoting from 'personal' is also done by the existing /publish
 * endpoint. This route exists so the admin UI can use one verb (restore)
 * for "bring this back to life" across multiple starting statuses.
 */
import { draftSlug, isDraftSlug, publishedSlug } from '@/lib/generator/slug';
import { NextResponse, type NextRequest } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db/client';
import { bundles } from '@/lib/db/schema';
import { requireEditor } from '@/lib/auth/session';
import { refreshAfterBundleChange } from '@/lib/generator/revalidate-bundle';

export const runtime = 'nodejs';

interface RouteContext {
  params: Promise<{ slug: string }>;
}

const BodySchema = z.object({
  targetStatus: z.enum(['published', 'pending_review']).optional(),
  reviewNotes: z.string().max(2000).optional(),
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
  let body: z.infer<typeof BodySchema>;
  try {
    body = BodySchema.parse(await req.json().catch(() => ({})));
  } catch {
    return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
  }
  const target = body.targetStatus ?? 'published';

  const [existing] = await db
    .select({ id: bundles.id, status: bundles.status, publishedAt: bundles.publishedAt })
    .from(bundles)
    .where(eq(bundles.slug, slug))
    .limit(1);
  if (!existing) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  // Disallow no-op transitions to keep the audit log clean.
  if (existing.status === target) {
    return NextResponse.json(
      { error: `Bundle is already ${target}` },
      { status: 409 },
    );
  }

  const now = new Date();
  // Published design skills have a clean address; anything restored to a
  // non-public status gets an unguessable draft address again.
  const finalSlug =
    target === 'published' ? await publishedSlug(slug) : isDraftSlug(slug) ? slug : draftSlug(slug);
  const changed = await db
    .update(bundles)
    .set({
      status: target,
      slug: finalSlug,
      // First-time publish sets publishedAt; subsequent restores leave it.
      publishedAt: target === 'published' && !existing.publishedAt ? now : existing.publishedAt,
      reviewedBy: editor.id,
      reviewedAt: now,
      reviewNotes: body.reviewNotes ?? null,
      updatedAt: now,
    })
    // Only if nobody changed it since we read it (e.g. the owner deleted it).
    .where(and(eq(bundles.id, existing.id), eq(bundles.status, existing.status)))
    .returning({ id: bundles.id });
  if (changed.length === 0) {
    return NextResponse.json(
      { error: 'conflict', message: 'This design skill just changed (the owner may have deleted it). Refresh and try again.' },
      { status: 409 },
    );
  }

  refreshAfterBundleChange([slug, finalSlug]);
  return NextResponse.json({ ok: true, slug: finalSlug, status: target });
}
