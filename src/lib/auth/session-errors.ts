/**
 * Which session-check failures are ordinary ("this person isn't signed in")
 * and which mean something is broken on our side.
 *
 * getCurrentUser treats both as "not signed in", but only the ordinary ones
 * stay quiet. A missing or bad FIREBASE_ADMIN_CREDENTIALS_B64, a module that
 * fails to load (the August 2026 outage) or a database outage used to look
 * exactly like everyone being signed out, with nothing in the logs.
 */
const ORDINARY_CODES = new Set([
  'auth/session-cookie-expired',
  'auth/session-cookie-revoked',
  'auth/argument-error', // malformed or tampered cookie
  'auth/invalid-session-cookie-duration',
  'auth/user-disabled',
  'auth/user-not-found',
  'auth/id-token-expired',
  'auth/id-token-revoked',
]);

export function isOrdinarySessionError(err: unknown): boolean {
  const code = (err as { code?: unknown; errorInfo?: { code?: unknown } } | null)?.code ??
    (err as { errorInfo?: { code?: unknown } } | null)?.errorInfo?.code;
  return typeof code === 'string' && ORDINARY_CODES.has(code);
}
