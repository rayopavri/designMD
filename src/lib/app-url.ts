/**
 * Normalizes NEXT_PUBLIC_APP_URL: trims stray whitespace or newlines (easy to
 * paste into the Vercel dashboard) and drops trailing slashes, so
 * `${appUrl}/path` never produces `//path`. Firebase rejects such a continue
 * URL for email-link sign-in with auth/invalid-continue-uri.
 */
export function normalizeAppUrl(value: unknown): unknown {
  return typeof value === 'string' ? value.trim().replace(/\/+$/, '') : value;
}
