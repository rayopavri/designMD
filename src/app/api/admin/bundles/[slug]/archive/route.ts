/**
 * POST /api/admin/bundles/[slug]/archive
 *
 * Editor-only soft-delete. Sets status='archived'. Allowed from any
 * status except 'archived' (idempotent: already-archived returns ok).
 *
 * Body: { reviewNotes?: string }
 */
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

const BodySchema = z.object({ reviewNotes: z.string().max(2000).optional() });

export async function POST(req: NextRequest, ctx: RouteContext) {
  let editor;
  try {
    editor = await requireEditor();
  } catch (res) {
    if (res instanceof Response) return res;
    throw res;
  }

  const { slug } = await ctx.params;
  const parsedBody = BodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsedBody.success) {
    return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
  }
  const body = parsedBody.data;

  const [existing] = await db
    .select({ id: bundles.id, status: bundles.status })
    .from(bundles)
    .where(eq(bundles.slug, slug))
    .limit(1);
  if (!existing) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  if (existing.status === 'archived') {
    return NextResponse.json({ ok: true, alreadyArchived: true });
  }

  const changed = await db
    .update(bundles)
    .set({
      status: 'archived',
      reviewedBy: editor.id,
      reviewedAt: new Date(),
      reviewNotes: body.reviewNotes ?? null,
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
  return NextResponse.json({ ok: true, slug });
}
