/**
 * POST /api/admin/discovery/[id]
 *
 * Editor-only. Acts on one discovery candidate:
 *   { action: 'generate' }                → start the generation pipeline (private draft)
 *   { action: 'reject', reason?: string } → mark it rejected
 */
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requireEditor } from '@/lib/auth/session';
import { generateFromCandidate, rejectCandidate } from '@/lib/discovery/review';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';

export const runtime = 'nodejs';
export const maxDuration = 60;

interface RouteContext {
  params: Promise<{ id: string }>;
}

const BodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('generate') }),
  z.object({ action: z.literal('reject'), reason: z.string().trim().max(500).optional() }),
]);

export async function POST(req: NextRequest, ctx: RouteContext) {
  let editor;
  try {
    editor = await requireEditor();
  } catch (res) {
    if (res instanceof Response) return res;
    throw res;
  }

  const { id } = await ctx.params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  const body = BodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
  }

  try {
    const result =
      body.data.action === 'generate'
        ? await generateFromCandidate(id, editor.id)
        : await rejectCandidate(id, editor.id, body.data.reason || 'editor_rejected');
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json(result);
  } catch (err) {
    console.error('[admin/discovery] action failed:', safeDiagnosticErrorDetail(err));
    return NextResponse.json({ error: 'Something went wrong. Try again.' }, { status: 500 });
  }
}
