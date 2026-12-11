/**
 * POST /api/admin/bundles/[slug]/publish
 *
 * Editor-only. Promotes a pending_review bundle (or the editor's own
 * private draft) to published, once its DESIGN.md exists and no run is
 * still writing it. Records who reviewed it and when.
 *
 * Body: { reviewNotes?: string }
 */
import { activeRunForBundle } from '@/lib/generator/active-run';
import { publishedSlug } from '@/lib/generator/slug';
import { NextResponse, type NextRequest } from 'next/server';
import { and, eq, sql } from 'drizzle-orm';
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
    .select({
      id: bundles.id,
      status: bundles.status,
      submittedAt: bundles.submittedAt,
      createdBy: bundles.createdBy,
      hasDesignMd: sql<boolean>`${bundles.designMd} IS NOT NULL`,
    })
    .from(bundles)
    .where(eq(bundles.slug, slug))
    .limit(1);
  if (!existing) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  if (existing.status === 'published') {
    return NextResponse.json({ ok: true, alreadyPublished: true });
  }
  if (existing.status !== 'pending_review' && existing.status !== 'personal') {
    return NextResponse.json(
      { error: `Cannot publish from status ${existing.status}` },
      { status: 409 },
    );
  }
  // A private draft belongs to its creator: editors may publish their own,
  // but someone else's only once it has been submitted for review.
  if (existing.status === 'personal' && existing.createdBy !== editor.id) {
    return NextResponse.json(
      { error: "This is someone else's private draft. It can only be published once it is submitted for review." },
      { status: 409 },
    );
  }
  if (!existing.hasDesignMd) {
    return NextResponse.json(
      { error: 'This design skill has no DESIGN.md yet. Wait for the run to finish.' },
      { status: 409 },
    );
  }
  const running = await activeRunForBundle(existing.id);
  if (running) {
    return NextResponse.json(
      { error: 'A run is still updating this design skill. Publish it once the run finishes.' },
      { status: 409 },
    );
  }

  const now = new Date();
  // Only overwrite reviewNotes when the editor explicitly provided one in
  // the request body — otherwise preserve the Phase 2 lint summary that
  // runAuthorDesignMd stored there. The admin Publish button POSTs an
  // empty body, so without this guard every publish click wipes the
  // linter audit trail.
  //
  // submittedAt defaults to null for personal bundles (the Phase 2
  // promotion paths only set it for autoPublish / pending_review /
  // shouldPromote). When publishing directly from personal, seed it to
  // now() so the trending sort (desc(submittedAt) with default NULLS
  // FIRST) doesn't pin null-submittedAt rows to the top of the list.
  // A draft's unguessable address becomes its clean public one.
  const finalSlug = await publishedSlug(slug);
  const changed = await db
    .update(bundles)
    .set({
      status: 'published',
      slug: finalSlug,
      publishedAt: now,
      reviewedBy: editor.id,
      reviewedAt: now,
      submittedAt: existing.submittedAt ?? now,
      ...(body.reviewNotes !== undefined ? { reviewNotes: body.reviewNotes } : {}),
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

  // The detail page is cached for a few minutes; drop it (both addresses) so
  // the "draft" banner disappears as soon as the editor confirms, and refresh
  // the listings and search so it shows up there too.
  refreshAfterBundleChange([slug, finalSlug]);
  return NextResponse.json({ ok: true, slug: finalSlug });
}
