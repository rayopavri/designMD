/**
 * GET  /api/me — returns the current session user, or null when logged out.
 * PATCH /api/me — updates displayName, handle, and/or preferredTools.
 * DELETE /api/me — deletes the account (see below).
 */
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { isUniqueViolation } from '@/lib/db/errors';
import { users } from '@/lib/db/schema';
import { touchLastSeen } from '@/lib/db/queries/users';
import { getCurrentUser, requireAuth, SESSION_COOKIE } from '@/lib/auth/session';
import { deleteAccountData } from '@/lib/auth/delete-account';
import { deleteScreenshots } from '@/lib/storage/screenshots';
import { refreshAfterBundleChange } from '@/lib/generator/revalidate-bundle';
import { adminAuth } from '@/lib/auth/firebase-admin';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';

export async function GET() {
  const user = await getCurrentUser();
  // The site calls this on every load, so it doubles as the "active user"
  // signal for the admin dashboard (throttled to one write an hour).
  if (user) await touchLastSeen(user);
  return NextResponse.json({ user });
}

const VALID_TOOLS = ['claude', 'cursor', 'lovable', 'figma-make', 'replit', 'v0'] as const;

const PatchSchema = z.object({
  displayName: z.string().min(1).max(50).optional(),
  handle: z.string().regex(/^[a-z0-9-]{3,30}$/).nullable().optional(),
  preferredTools: z.array(z.enum(VALID_TOOLS)).max(6).optional(),
});

export async function PATCH(req: NextRequest) {
  let user;
  try {
    user = await requireAuth();
  } catch (res) {
    if (res instanceof Response) return res;
    throw res;
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }

  const parsed = PatchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'validation_error', details: parsed.error.flatten() }, { status: 400 });
  }

  const patch = parsed.data;
  if (Object.keys(patch).length === 0) {
    return NextResponse.json({ error: 'empty_patch' }, { status: 400 });
  }

  try {
    const [updated] = await db
      .update(users)
      .set({
        ...(patch.displayName !== undefined ? { displayName: patch.displayName } : {}),
        ...(patch.handle !== undefined ? { handle: patch.handle } : {}),
        ...(patch.preferredTools !== undefined ? { preferredTools: patch.preferredTools } : {}),
      })
      .where(eq(users.id, user.id))
      .returning({
        id: users.id,
        email: users.email,
        displayName: users.displayName,
        avatarUrl: users.avatarUrl,
        handle: users.handle,
        preferredTools: users.preferredTools,
        authProvider: users.authProvider,
        createdAt: users.createdAt,
      });

    return NextResponse.json({ user: updated });
  } catch (err: unknown) {
    if (isUniqueViolation(err)) {
      return NextResponse.json({ error: 'handle_taken' }, { status: 409 });
    }
    throw err;
  }
}

const DeleteSchema = z.object({ confirm: z.literal('DELETE') });

/**
 * DELETE /api/me — deletes the signed-in person's account.
 * Body: { confirm: "DELETE" } (guards against a stray request).
 * Account data is removed first (deleteAccountData), then the Firebase user,
 * then the session cookie is cleared.
 */
export async function DELETE(req: NextRequest) {
  let user;
  try {
    user = await requireAuth();
  } catch (res) {
    if (res instanceof Response) return res;
    throw res;
  }

  const parsed = DeleteSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: 'confirmation_required' }, { status: 400 });
  }

  let removed;
  try {
    removed = await deleteAccountData(user.id);
  } catch (err) {
    console.error('[me] account delete failed:', safeDiagnosticErrorDetail(err));
    return NextResponse.json(
      { error: 'delete_failed', message: 'We couldn’t delete your account just now. Nothing was removed. Please try again in a minute.' },
      { status: 500 },
    );
  }

  // Outside the transaction: storage and page caches. Best-effort.
  await deleteScreenshots(removed.deletedDrafts);
  refreshAfterBundleChange([...removed.deletedDrafts.map((d) => d.slug), ...removed.anonymisedSlugs]);

  try {
    await adminAuth().deleteUser(user.firebaseUid);
  } catch (err) {
    // The account data is already gone. A Firebase user left behind can only
    // sign in to a fresh, empty account; log it so it can be removed by hand.
    console.error('[me] Firebase user delete failed after account delete:', safeDiagnosticErrorDetail(err));
  }

  const res = NextResponse.json({ ok: true });
  res.cookies.set({
    name: SESSION_COOKIE,
    value: '',
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  });
  return res;
}
