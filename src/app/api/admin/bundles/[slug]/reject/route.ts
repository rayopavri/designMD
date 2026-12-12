/**
 * POST /api/admin/bundles/[slug]/reject
 *
 * Editor-only. Marks a pending_review bundle as rejected with a reason.
 *
 * Body: { reviewNotes: string }
 */
import { after, NextResponse, type NextRequest } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db/client';
import { bundles } from '@/lib/db/schema';
import { requireEditor } from '@/lib/auth/session';
import { refreshAfterBundleChange } from '@/lib/generator/revalidate-bundle';
import { notifyBundlesReviewed } from '@/lib/email/notify';

export const runtime = 'nodejs';

interface RouteContext {
  params: Promise<{ slug: string }>;
}

const BodySchema = z.object({ reviewNotes: z.string().min(1).max(2000) });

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
    body = BodySchema.parse(await req.json());
  } catch {
    return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
  }

  const [existing] = await db
    .select({ id: bundles.id, status: bundles.status })
    .from(bundles)
    .where(eq(bundles.slug, slug))
    .limit(1);
  if (!existing) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  if (existing.status === 'rejected') {
    return NextResponse.json({ ok: true, alreadyRejected: true });
  }
  if (existing.status === 'published') {
    return NextResponse.json(
      { error: 'Cannot reject a published bundle; archive it instead' },
      { status: 409 },
    );
  }

  const changed = await db
    .update(bundles)
    .set({
      status: 'rejected',
      reviewedBy: editor.id,
      reviewedAt: new Date(),
      reviewNotes: body.reviewNotes,
      updatedAt: new Date(),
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

  refreshAfterBundleChange([slug]);
  after(() =>
    notifyBundlesReviewed([existing.id], editor.id, { status: 'rejected', reason: body.reviewNotes }),
  );
  return NextResponse.json({ ok: true, slug });
}
