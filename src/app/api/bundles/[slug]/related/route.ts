/**
 * GET /api/bundles/[slug]/related
 *
 * Returns up to 6 published bundles related to the given bundle: same
 * industry (business profile) or primary category, same industry first. Always returns a
 * (possibly empty) list — an unknown slug yields `{ data: [] }`.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { getRelatedBundles } from '@/lib/db/queries/bundles';
import { rateLimitByIp, tooManyRequests } from '@/lib/rate-limit/by-ip';

interface RouteContext {
  params: Promise<{ slug: string }>;
}

export async function GET(req: NextRequest, ctx: RouteContext) {
  const rl = await rateLimitByIp(req, { limit: 120, window: '1 m', prefix: 'rl:related' });
  if (!rl.ok) return tooManyRequests(rl);
  const { slug } = await ctx.params;
  if (!slug || slug.length > 200) {
    return NextResponse.json({ error: 'Invalid slug' }, { status: 400 });
  }
  const result = await getRelatedBundles(slug);
  return NextResponse.json({
    data: result.items,
    sourceIndustry: result.sourceIndustry,
    sourceCategoryName: result.sourceCategoryName,
    sourceCategorySlug: result.sourceCategorySlug,
  });
}
