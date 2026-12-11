/**
 * Extract the client IP address from a request.
 *
 * Vercel sets `x-forwarded-for` (and `x-real-ip`) on incoming requests.
 * `NextRequest.ip` was removed from the App Router runtime, so we read
 * the headers directly.
 *
 * Returns `'unknown'` if no IP can be determined — callers should
 * decide whether to bucket all unknowns into one rate-limit key (safe
 * default) or skip rate limiting entirely.
 */
export function getClientIp(req: Request): string {
  const xff = req.headers.get('x-forwarded-for');
  if (xff) {
    // x-forwarded-for is a comma-separated list; first entry is the
    // original client (the rest are proxies).
    const first = xff.split(',')[0]?.trim();
    if (first) return rateLimitBucket(first);
  }
  const realIp = req.headers.get('x-real-ip');
  if (realIp) return rateLimitBucket(realIp.trim());
  return 'unknown';
}

/**
 * The key rate limits count against. Every result of getClientIp is used only
 * for rate limiting, so IPv6 addresses are grouped by their /64 network: one
 * home or server normally gets a whole /64, and rotating through it must not
 * mint new "first free run" identities. IPv4 (and IPv4-mapped IPv6) is kept
 * as-is.
 */
export function rateLimitBucket(ip: string): string {
  const addr = ip.replace(/^\[|\]$/g, '').split('%')[0];
  if (!addr.includes(':')) return addr;
  const mapped = addr.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped) return mapped[1];
  const [head, tail] = addr.split('::');
  const headParts = head ? head.split(':') : [];
  const tailParts = tail !== undefined && tail !== '' ? tail.split(':') : [];
  const missing = addr.includes('::') ? 8 - headParts.length - tailParts.length : 0;
  const parts = [...headParts, ...Array(Math.max(missing, 0)).fill('0'), ...tailParts];
  if (parts.length < 4 || parts.some((p) => !/^[0-9a-f]{1,4}$/i.test(p))) return addr.toLowerCase();
  return `${parts.slice(0, 4).map((p) => parseInt(p, 16).toString(16)).join(':')}::/64`;
}
