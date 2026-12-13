import type { NextRequest } from 'next/server';
import { env } from '@/lib/env';

/** Sites a sign-in link may return to (all in Firebase's authorized domains). */
const SIGN_IN_ORIGINS = new Set(['https://uiuxskills.com', 'https://www.uiuxskills.com']);

/**
 * The link returns the person to the site they asked from, so a sign-in
 * started on uiuxskills.com ends there even while NEXT_PUBLIC_APP_URL still
 * names an older deployment address. Any other origin falls back to the env.
 */
export function signInOrigin(req: Pick<NextRequest, 'nextUrl'>): string {
  const origin = req.nextUrl.origin;
  return SIGN_IN_ORIGINS.has(origin) ? origin : env.NEXT_PUBLIC_APP_URL;
}
