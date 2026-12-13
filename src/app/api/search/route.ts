/**
 * GET /api/search?q=...&type=...&industry=...
 *
 * Full-text search across published bundles via the Orama in-memory index.
 * Falls back to a DB ilike query when the index fails so the UI keeps working.
 * Query: 2–120 chars, optional when `type` (business type) or `industry` is
 * given — then every matching bundle is listed. Both take the slugs in
 * src/lib/ai/business-profile.ts; an unknown slug is a 400 that lists them.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { searchBundles, type SearchFilters } from '@/lib/search';
import { BUSINESS_TYPES, INDUSTRIES, type BusinessType, type Industry } from '@/lib/ai/business-profile';
import { listPublishedBundles } from '@/lib/db/queries/bundles';
import { rateLimitByIp, tooManyRequests } from '@/lib/rate-limit/by-ip';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const rl = await rateLimitByIp(req, { limit: 30, window: '1 m', prefix: 'rl:search' });
  if (!rl.ok) return tooManyRequests(rl);

  const params = req.nextUrl.searchParams;
  const q = params.get('q')?.trim() ?? '';
  const type = params.get('type')?.trim() || null;
  const industry = params.get('industry')?.trim() || null;

  if (type && !(BUSINESS_TYPES as readonly string[]).includes(type)) {
    return NextResponse.json({ error: 'unknown_type', allowed: BUSINESS_TYPES }, { status: 400 });
  }
  if (industry && !(INDUSTRIES as readonly string[]).includes(industry)) {
    return NextResponse.json({ error: 'unknown_industry', allowed: INDUSTRIES }, { status: 400 });
  }
  const filters: SearchFilters = {
    ...(type ? { businessType: type as BusinessType } : {}),
    ...(industry ? { industry: industry as Industry } : {}),
  };
  const filtered = Boolean(type || industry);

  if (q.length < 2 && !(filtered && q.length === 0)) {
    return NextResponse.json({ error: 'query_too_short' }, { status: 400 });
  }
  if (q.length > 120) {
    return NextResponse.json({ error: 'query_too_long' }, { status: 400 });
  }

  try {
    const hits = await searchBundles(q, filters);
    return NextResponse.json({ data: hits });
  } catch (err) {
    console.error(
      '[search] Orama error, falling back to DB:',
      safeDiagnosticErrorDetail(err),
    );
    const { items } = await listPublishedBundles({ ...(q ? { q } : {}), limit: 60 });
    const fallback = items
      .filter(
        (b) =>
          (!type || b.businessProfile?.type === type) &&
          (!industry || b.businessProfile?.industry === industry),
      )
      .slice(0, 30)
      .map((b) => ({
        slug: b.slug,
        title: b.title,
        description: b.description,
        score: 1,
        businessType: b.businessProfile?.type ?? null,
        industry: b.businessProfile?.industry ?? null,
        niche: b.businessProfile?.niche ?? null,
      }));
    return NextResponse.json({ data: fallback });
  }
}
