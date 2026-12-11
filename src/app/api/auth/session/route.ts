/**
 * Session cookie endpoint.
 *
 * POST { idToken } → verifies the Firebase ID token, upserts the user row,
 *                    sets a session cookie, and returns the user.
 * DELETE → clears the session cookie.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { adminAuth } from '@/lib/auth/firebase-admin';
import { isAccountLinkRequiredError } from '@/lib/auth/account-linking';
import { SESSION_COOKIE, SESSION_DURATION_MS } from '@/lib/auth/session';
import { upsertUserFromFirebase } from '@/lib/db/queries/users';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';
import { rateLimitByIp, tooManyRequests } from '@/lib/rate-limit/by-ip';

const BodySchema = z.object({
  idToken: z.string().min(10),
});

// Firebase error codes that mean the token itself was refused. Anything else
// (network errors, auth/internal-error, key fetch failures) is our problem,
// not the person's, and must not look like a bad token.
const TOKEN_REJECTION_CODES = new Set([
  'auth/argument-error',
  'auth/id-token-expired',
  'auth/id-token-revoked',
  'auth/invalid-id-token',
  'auth/user-disabled',
  'auth/user-not-found',
]);

function firebaseErrorCode(err: unknown): string | null {
  return err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code) : null;
}

/** The method used for THIS sign-in, from the verified token's
 * `firebase.sign_in_provider` (providerData order is not reliable once an
 * account has more than one provider linked). */
function deriveProvider(signInProvider: string | undefined): 'google' | 'github' | 'email' {
  if (signInProvider === 'google.com') return 'google';
  if (signInProvider === 'github.com') return 'github';
  // password, emailLink, custom etc. all map to "email"
  return 'email';
}

export async function POST(req: NextRequest) {
  // Each call verifies a token with Firebase and writes the user row.
  const rl = await rateLimitByIp(req, { limit: 20, window: '1 m', prefix: 'rl:auth-session' });
  if (!rl.ok) return tooManyRequests(rl);
  let parsed: z.infer<typeof BodySchema>;
  try {
    parsed = BodySchema.parse(await req.json());
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }

  let auth: ReturnType<typeof adminAuth>;
  try {
    auth = adminAuth();
  } catch (err) {
    console.error('[auth/session] Firebase initialization failed:', safeDiagnosticErrorDetail(err));
    return NextResponse.json({ error: 'auth_unavailable' }, { status: 503 });
  }

  // 1. Verify the ID token (rejects expired/forged tokens).
  let decoded;
  try {
    decoded = await auth.verifyIdToken(parsed.idToken, true);
  } catch (err) {
    const code = firebaseErrorCode(err);
    if (code && TOKEN_REJECTION_CODES.has(code)) {
      console.info('[auth/session] ID token refused:', code);
      return NextResponse.json({ error: 'Invalid ID token' }, { status: 401 });
    }
    console.error('[auth/session] ID token verification failed:', safeDiagnosticErrorDetail(err));
    return NextResponse.json({ error: 'auth_unavailable' }, { status: 503 });
  }

  // 2. Mint a session cookie from the verified ID token.
  let sessionCookie: string;
  try {
    sessionCookie = await auth.createSessionCookie(parsed.idToken, {
      expiresIn: SESSION_DURATION_MS,
    });
  } catch (err) {
    console.error('[auth/session] session cookie creation failed:', safeDiagnosticErrorDetail(err));
    return NextResponse.json({ error: 'auth_unavailable' }, { status: 503 });
  }

  // 3. Upsert the DB row so we have a local user record.
  let firebaseUser;
  try {
    firebaseUser = await auth.getUser(decoded.uid);
  } catch (err) {
    console.error('[auth/session] Firebase user lookup failed:', safeDiagnosticErrorDetail(err));
    return NextResponse.json({ error: 'auth_unavailable' }, { status: 503 });
  }
  // Every account needs an email (users.email is unique and not null). A
  // GitHub account can have no verified email Firebase can read; refuse it
  // with a code the sign-in card explains, instead of storing ''.
  const email = firebaseUser.email ?? decoded.email ?? null;
  if (!email) {
    return NextResponse.json({ error: 'email_required', code: 'auth/email-required' }, { status: 400 });
  }
  let user;
  try {
    user = await upsertUserFromFirebase({
      firebaseUid: decoded.uid,
      email,
      emailVerified: firebaseUser.emailVerified,
      displayName: firebaseUser.displayName ?? null,
      avatarUrl: firebaseUser.photoURL ?? null,
      authProvider: deriveProvider(decoded.firebase?.sign_in_provider),
    });
  } catch (err) {
    if (isAccountLinkRequiredError(err)) {
      return NextResponse.json({ error: 'account_link_required' }, { status: 409 });
    }
    console.error('[auth/session] failed to upsert user row:', safeDiagnosticErrorDetail(err));
    return NextResponse.json({ error: 'Failed to create user record' }, { status: 500 });
  }

  // 4. Set the session cookie.
  const res = NextResponse.json({ user });
  res.cookies.set({
    name: SESSION_COOKIE,
    value: sessionCookie,
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: Math.floor(SESSION_DURATION_MS / 1000),
  });
  return res;
}

export async function DELETE(req: NextRequest) {
  // End the session on the server too, not just in this browser: a copied
  // session cookie would otherwise keep working until it expires (5 days).
  // Session checks use verifySessionCookie(..., checkRevoked = true), so this
  // signs the person out everywhere. Best-effort: the cookie is cleared anyway.
  const sessionCookie = req.cookies.get(SESSION_COOKIE)?.value;
  if (sessionCookie) {
    try {
      const decoded = await adminAuth().verifySessionCookie(sessionCookie);
      await adminAuth().revokeRefreshTokens(decoded.sub);
    } catch (err) {
      console.warn('[auth/session] sign-out revoke skipped:', safeDiagnosticErrorDetail(err));
    }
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
