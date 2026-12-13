/**
 * Awwwards "Sites of the Day": parsers and a polite page fetcher.
 *
 * Every Site of the Day has already been judged on its design by the Awwwards
 * jury, so these are visually deliberate brand, agency and campaign sites.
 * The daily backfill (src/lib/discovery/awwwards-backfill.ts) uses this module
 * to start generations for winners scoring at least AWWWARDS_MIN_SCORE.
 *
 * Awwwards has no API or feed, so this reads public pages (robots.txt allows
 * both and sets no crawl delay):
 *   1. The listing, https://www.awwwards.com/websites/sites_of_the_day/?page=N,
 *      newest first, about 60 winners a page. Each card is an
 *      `<li data-collectable-model-value="{json}">` whose JSON holds the id,
 *      slug, title, tags and award date. The card's "visit" button
 *      (`data-controller="visit-count"`) links to the live site; its avatar
 *      link credits the agency or designer.
 *   2. The site's own Awwwards page, /sites/<slug>, for the overall jury score
 *      (`.box-score__note <strong>7.33</strong>`), which the listing lacks.
 *
 * The fetcher sends one request at a time, spaced out, and tries a direct
 * fetch first; when that is refused (bot protection) and a Firecrawl key is
 * configured, it switches to Firecrawl for the rest of the run (about a
 * credit a page). Parsing is split from fetching so the mappers stay pure and
 * testable.
 */
import type { RawCandidate } from './types';

export const AWWWARDS_SOTD_URL = 'https://www.awwwards.com/websites/sites_of_the_day/';
/** Lowest overall jury score (out of 10) a Site of the Day needs to be kept. */
export const AWWWARDS_MIN_SCORE = 7.4;
const AWWWARDS_BASE = 'https://www.awwwards.com';
const FETCH_TIMEOUT_MS = 12_000;
const MAX_TAGS = 12;
// A browser-like request: these are normal public pages.
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

interface AwwwardsCardModel {
  id?: number | string | null;
  slug?: string | null;
  title?: string | null;
  createdAt?: number | null;
  tags?: unknown;
  type?: string | null;
}

/** One Site of the Day card from the listing, before its score is known. */
export interface AwwwardsCard {
  id: string;
  slug: string;
  title: string | null;
  siteUrl: string;
  awwwardsUrl: string;
  /** Award date, or null when the card had none. */
  awardedAt: Date | null;
  tags: string[];
  authorHandle: string | null;
  authorUrl: string | null;
}

function decodeEntities(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&#x27;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, '&');
}

function attr(tag: string, name: string): string | null {
  const match = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return match ? decodeEntities(match[1]) : null;
}

/** The live site a card links to: an http(s) URL that is not Awwwards itself. */
function liveSiteUrl(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const host = url.hostname.toLowerCase();
    if (host === 'awwwards.com' || host.endsWith('.awwwards.com')) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function parseModel(raw: string): AwwwardsCardModel | null {
  try {
    const parsed = JSON.parse(decodeEntities(raw)) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as AwwwardsCardModel) : null;
  } catch {
    return null;
  }
}

/** Map the Sites of the Day listing HTML into cards, newest first. Pure — no network. */
export function parseAwwwardsListing(html: string): AwwwardsCard[] {
  if (!html) return [];
  const out: AwwwardsCard[] = [];
  const seen = new Set<string>();
  // Each chunk after the split starts at one card's model and runs to the next.
  const chunks = html.split(/\sdata-collectable-model-value="/).slice(1);
  for (const chunk of chunks) {
    const end = chunk.indexOf('"');
    if (end < 0) continue;
    const model = parseModel(chunk.slice(0, end));
    if (!model || model.id == null) continue;
    if (model.type && model.type !== 'submission') continue;
    // The slug addresses the page that carries the score.
    const slug = typeof model.slug === 'string' && /^[a-z0-9-]+$/i.test(model.slug) ? model.slug : null;
    if (!slug) continue;
    const id = String(model.id);
    if (seen.has(id)) continue;

    const card = chunk.slice(end);
    const visitTag = /<a\b[^>]*data-controller="visit-count"[^>]*>/.exec(card)?.[0];
    const siteUrl = liveSiteUrl(visitTag ? attr(visitTag, 'href') : null);
    if (!siteUrl) continue;

    const authorTag = /<a\b[^>]*class="avatar-name__link"[^>]*>/.exec(card)?.[0];
    const authorPath = authorTag ? attr(authorTag, 'href') : null;
    let authorUrl: string | null = null;
    if (authorPath) {
      try {
        authorUrl = new URL(authorPath, AWWWARDS_BASE).toString();
      } catch {
        authorUrl = null;
      }
    }
    const authorName = /class="avatar-name__title"[^>]*>([^<]+)</.exec(card)?.[1];

    seen.add(id);
    out.push({
      id,
      slug,
      title: model.title ?? null,
      siteUrl,
      awwwardsUrl: `${AWWWARDS_BASE}/sites/${slug}`,
      awardedAt: typeof model.createdAt === 'number' ? new Date(model.createdAt * 1000) : null,
      tags: Array.isArray(model.tags)
        ? model.tags.filter((t): t is string => typeof t === 'string').slice(0, MAX_TAGS)
        : [],
      authorHandle: authorName ? decodeEntities(authorName).trim() || null : null,
      authorUrl,
    });
  }
  return out;
}

/**
 * The overall jury score (0-10) from a site's Awwwards page, or null when the
 * page has none. It is the first `.box-score__note`, in the page header.
 */
export function parseAwwwardsScore(html: string): number | null {
  const match = /class="box-score__note"[^>]*>\s*<strong>\s*(\d{1,2}(?:\.\d+)?)\s*<\/strong>/.exec(html);
  if (!match) return null;
  const score = Number(match[1]);
  return Number.isFinite(score) && score >= 0 && score <= 10 ? score : null;
}

/** The candidate for a card that cleared the score bar. */
export function cardToCandidate(card: AwwwardsCard, score: number): RawCandidate {
  return {
    sourceId: card.id,
    sourceUrl: card.siteUrl,
    rawContent: JSON.stringify({
      title: card.title,
      award: 'Awwwards Site of the Day',
      score,
      tags: card.tags,
      awwwardsUrl: card.awwwardsUrl,
      awardedAt: card.awardedAt ? card.awardedAt.toISOString() : null,
    }),
    authorHandle: card.authorHandle,
    authorUrl: card.authorUrl,
  };
}

/** The listing page URL; page 1 is the newest winners. */
export function awwwardsListingUrl(page: number): string {
  return page <= 1 ? AWWWARDS_SOTD_URL : `${AWWWARDS_SOTD_URL}?page=${Math.floor(page)}`;
}

/** A listing page that has site cards (a bot-challenge page has none). */
export function isAwwwardsListing(html: string): boolean {
  return html.includes('data-collectable-model-value=');
}

// ── Network ──────────────────────────────────────────────────────────────────

async function fetchDirect(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: {
      accept: 'text/html,application/xhtml+xml',
      'accept-language': 'en',
      'user-agent': USER_AGENT,
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Awwwards fetch failed: ${res.status}`);
  return res.text();
}

/** Firecrawl's raw-HTML fetch, or null when no key is configured. */
async function firecrawlFetcher(): Promise<((url: string) => Promise<string>) | null> {
  // Imported lazily so the pure parsers (and their tests) never load env.
  const { scrapeRawHtml, firecrawlConfigured } = await import('@/lib/ai/firecrawl');
  return firecrawlConfigured() ? scrapeRawHtml : null;
}

export interface AwwwardsFetcher {
  /**
   * Fetch one page and check it with `isValid` (a challenge page fails it).
   * Throws when neither the direct fetch nor Firecrawl returns a valid page.
   */
  get(url: string, isValid: (html: string) => boolean): Promise<string>;
  /** Requests sent so far (direct and Firecrawl). */
  readonly requests: number;
  /** Whether the run has switched to Firecrawl. */
  readonly viaFirecrawl: boolean;
}

/**
 * A fetcher that sends one request at a time, at least `minIntervalMs` apart.
 * Once a direct fetch is refused, later pages go straight to Firecrawl.
 */
export function createAwwwardsFetcher(opts: { minIntervalMs: number }): AwwwardsFetcher {
  let direct = true;
  let requests = 0;
  let lastAt = 0;

  const pace = async () => {
    const wait = lastAt + opts.minIntervalMs - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    lastAt = Date.now();
    requests += 1;
  };

  return {
    get requests() {
      return requests;
    },
    get viaFirecrawl() {
      return !direct;
    },
    async get(url, isValid) {
      let directErr: unknown = null;
      if (direct) {
        await pace();
        try {
          const html = await fetchDirect(url);
          if (isValid(html)) return html;
          directErr = new Error('Awwwards page had no expected content');
        } catch (err) {
          directErr = err;
        }
        direct = false;
      }
      const firecrawl = await firecrawlFetcher();
      if (!firecrawl) throw directErr ?? new Error('Awwwards refused the request and Firecrawl is not configured');
      await pace();
      const html = await firecrawl(url);
      if (!isValid(html)) throw new Error('Awwwards page had no expected content');
      return html;
    },
  };
}
