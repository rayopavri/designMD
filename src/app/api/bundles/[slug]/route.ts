/**
 * GET /api/bundles/[slug]
 *
 * Returns the full BundleDetail for a bundle that isn't archived, or 404.
 * Drafts are included on purpose: they are already viewable by link at
 * /library/[slug] (server-rendered with the same data), and the result page
 * polls this route for the companion prompt and screenshot of a fresh draft.
 * Listings and search still only show published bundles.
 *
 * Signed-out callers get the gated version (DESIGN.md teaser, no companion
 * prompt — see `@/lib/bundles/gate`). Every response is `private, no-store`
 * so the edge never caches one viewer's version for another.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { getVisibleBundleBySlug } from '@/lib/db/queries/bundles';
import { getCurrentUser } from '@/lib/auth/session';
import { redactBundleForViewer } from '@/lib/bundles/gate';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'private, no-store' };

interface RouteContext {
  params: Promise<{ slug: string }>;
}

export async function GET(_req: NextRequest, ctx: RouteContext) {
  const { slug } = await ctx.params;
  if (!slug || slug.length > 200) {
    return NextResponse.json({ error: 'Invalid slug' }, { status: 400, headers: NO_STORE });
  }
  const [bundle, user] = await Promise.all([getVisibleBundleBySlug(slug), getCurrentUser()]);
  if (!bundle) {
    return NextResponse.json({ error: 'Not found' }, { status: 404, headers: NO_STORE });
  }
  return NextResponse.json(
    { data: redactBundleForViewer(bundle, user !== null) },
    { headers: NO_STORE },
  );
}
