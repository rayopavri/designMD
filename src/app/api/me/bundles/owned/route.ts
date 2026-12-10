/**
 * GET /api/me/bundles/owned?slug=...
 *
 * Tells the result page whether the signed-in viewer owns this design skill,
 * and if so whether it can be submitted to the library (with the reasons in
 * plain words when it can't). Not signed in, or not the owner: { owned: false }.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { bundles } from '@/lib/db/schema';
import { getCurrentUser } from '@/lib/auth/session';
import { checkSubmitQuality } from '@/lib/generator/owner-actions';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const slug = req.nextUrl.searchParams.get('slug') ?? '';
  if (!slug || slug.length > 200) return NextResponse.json({ owned: false });
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ owned: false });

  const [bundle] = await db
    .select({
      id: bundles.id,
      status: bundles.status,
      coverageScore: bundles.coverageScore,
      reviewNotes: bundles.reviewNotes,
      hasDesignMd: sql<boolean>`${bundles.designMd} IS NOT NULL`,
    })
    .from(bundles)
    .where(and(eq(bundles.slug, slug), eq(bundles.createdBy, user.id)))
    .limit(1);
  if (!bundle || bundle.status === 'archived') return NextResponse.json({ owned: false });

  const quality = checkSubmitQuality(bundle);
  return NextResponse.json({
    owned: true,
    id: bundle.id,
    status: bundle.status,
    canSubmit: quality.ok,
    reasons: quality.ok ? [] : quality.reasons,
  });
}
