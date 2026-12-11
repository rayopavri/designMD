/**
 * POST /api/bundles/[slug]/track  { kind: "download" | "copy" }
 *
 * Counts a .zip download or a DESIGN.md / companion copy for the admin
 * dashboard. Sign-in required (both actions are gated to signed-in users),
 * rate-limited per IP so the counts can't be pumped.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requireAuth } from '@/lib/auth/session';
import { getVisibleBundleBySlug } from '@/lib/db/queries/bundles';
import { recordBundleEvent } from '@/lib/db/queries/bundle-events';
import { rateLimitByIp, tooManyRequests } from '@/lib/rate-limit/by-ip';

export const runtime = 'nodejs';

interface RouteContext {
  params: Promise<{ slug: string }>;
}

const BodySchema = z.object({ kind: z.enum(['download', 'copy']) });

export async function POST(req: NextRequest, ctx: RouteContext) {
  let user;
  try {
    user = await requireAuth();
  } catch (res) {
    if (res instanceof Response) return res;
    throw res;
  }
  const rl = await rateLimitByIp(req, { limit: 30, window: '1 m', prefix: 'rl:track' });
  if (!rl.ok) return tooManyRequests(rl);

  const parsed = BodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'invalid_request' }, { status: 400 });

  const { slug } = await ctx.params;
  if (!slug || slug.length > 200) return NextResponse.json({ error: 'invalid_request' }, { status: 400 });
  const bundle = await getVisibleBundleBySlug(slug);
  if (!bundle) return NextResponse.json({ error: 'not_found' }, { status: 404 });

  await recordBundleEvent({ bundleId: bundle.id, userId: user.id, kind: parsed.data.kind });
  return new NextResponse(null, { status: 204 });
}
