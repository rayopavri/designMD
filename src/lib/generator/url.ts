/**
 * URL normalization for duplicate detection.
 *
 * Two visually different URLs should normalize to the same string when
 * they point to the "same brand surface". This is the field we index on
 * to detect re-submissions.
 *
 * Rules:
 *   - lowercase host
 *   - strip leading "www."
 *   - strip trailing slash
 *   - strip fragment
 *   - drop tracking query params (utm_*, gclid, fbclid, ref, ref_src)
 *   - sort remaining query params alphabetically
 *   - keep the path verbatim (case-sensitive, since /docs/ vs /Docs/ may matter)
 */

const TRACKING_PARAM_PREFIXES = ['utm_'];
const TRACKING_PARAMS = new Set(['gclid', 'fbclid', 'ref', 'ref_src', 'mc_cid', 'mc_eid']);

export function normalizeUrl(input: string): string {
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error(`Invalid URL: ${input}`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`URL must be http or https, got ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('URL must not include credentials');
  }

  // Lowercase host, strip www.
  let host = parsed.hostname.toLowerCase();
  if (host.startsWith('www.')) host = host.slice(4);

  // Build query without tracking params, sorted.
  const params = Array.from(parsed.searchParams.entries())
    .filter(([k]) => {
      const key = k.toLowerCase();
      if (TRACKING_PARAMS.has(key)) return false;
      if (TRACKING_PARAM_PREFIXES.some((p) => key.startsWith(p))) return false;
      return true;
    })
    .sort(([a], [b]) => a.localeCompare(b));
  const query = params.length > 0 ? `?${new URLSearchParams(params).toString()}` : '';

  // Strip trailing slash from path (but keep "/" for root).
  let path = parsed.pathname;
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);

  return `${parsed.protocol}//${host}${path}${query}`;
}

export function extractDomain(input: string): string {
  const parsed = new URL(input);
  let host = parsed.hostname.toLowerCase();
  if (host.startsWith('www.')) host = host.slice(4);
  return host;
}

// ─── User-typed site input ───────────────────────────────────

export type ParsedSiteInput =
  | { ok: true; url: string }
  | { ok: false; reason: 'empty' | 'invalid' | 'host' };

// A present scheme ("https://", "HTTP://", "ftp://") — matched case-insensitively.
const SCHEME_PATTERN = /^[a-z][a-z\d+.-]*:\/\//i;
// A mistyped http(s) prefix: "https//", "https:/", "http:", "https:". The
// lookahead requires ":" or "/" right after "http(s)", so real hosts that
// merely start with "http" (httpie.io, http.cat) are left alone.
const MISTYPED_HTTP_PREFIX = /^https?(?::\/{0,2}|\/{1,2})(?=[^/])/i;

/**
 * Turns whatever a person typed into the site box into an absolute http(s)
 * URL. "https://" and "www." are optional and case-insensitive: "aa.com",
 * "www.aa.com", "HTTPS://AA.COM", "https//aa.com" and "//aa.com" all work.
 * The host keeps its "www." here; normalizeUrl() strips it for dedupe.
 */
export function parseSiteInput(input: string): ParsedSiteInput {
  let raw = input.trim().replace(/\s+/g, '');
  if (!raw) return { ok: false, reason: 'empty' };

  if (!SCHEME_PATTERN.test(raw)) {
    raw = raw.replace(MISTYPED_HTTP_PREFIX, '').replace(/^\/+/, '');
    raw = `https://${raw}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'invalid' };
  }

  const host = parsed.hostname.replace(/^www\./, '');
  if (!host.includes('.') || host.length < 4 || host.startsWith('.') || host.endsWith('.')) {
    return { ok: false, reason: 'host' };
  }
  return { ok: true, url: parsed.toString() };
}
