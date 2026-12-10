/**
 * GET /api/bundles/[slug]
 *
 * Returns the full BundleDetail for a bundle that isn't archived, or 404.
 * Drafts are included on purpose: they are already viewable by link at
 * /library/[slug] (server-rendered with the same data), and the result page
 * polls this route for the companion prompt and screenshot of a fresh draft.
 * Listings and search still only show published bundles.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { getVisibleBundleBySlug } from '@/lib/db/queries/bundles';

interface RouteContext {
  params: Promise<{ slug: string }>;
}

export async function GET(_req: NextRequest, ctx: RouteContext) {
  const { slug } = await ctx.params;
  if (!slug || slug.length > 200) {
    return NextResponse.json({ error: 'Invalid slug' }, { status: 400 });
  }
  const bundle = await getVisibleBundleBySlug(slug);
  if (!bundle) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  return NextResponse.json({ data: bundle });
}
