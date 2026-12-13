/**
 * Awwwards "Sites of the Day" source adapter.
 *
 * Every Site of the Day has already been judged on its design by the Awwwards
 * jury, so this source brings in what Hacker News and GitHub rarely do:
 * visually deliberate brand, agency and campaign sites. Only winners whose
 * overall jury score is at least AWWWARDS_MIN_SCORE (7.40 / 10) are kept.
 *
 * Awwwards has no API or feed, so this reads public pages:
 *   1. The listing, https://www.awwwards.com/websites/sites_of_the_day/.
 *      Each card is an `<li data-collectable-model-value="{json}">` whose JSON
 *      holds the id, slug, title, tags and award date. The card's "visit"
 *      button (`data-controller="visit-count"`) links to the live site, which
 *      becomes the candidate URL; its avatar link credits the agency or
 *      designer.
 *   2. The site's own Awwwards page, /sites/<slug>, for the overall score
 *      (`.box-score__note <strong>7.33</strong>`), which the listing does not
 *      show. Only winners from the last AWWWARDS_LOOKBACK_DAYS are scored, so
 *      a weekly run opens about ten pages.
 *
 * Pages are fetched directly first. If that is refused (bot protection) and a
 * Firecrawl key is configured, they are fetched through Firecrawl instead
 * (about a credit a page). Parsing is split from fetching so the mappers stay
 * pure and testable.
 */
import type { RawCandidate } from './types';

export const AWWWARDS_SOTD_URL = 'https://www.awwwards.com/websites/sites_of_the_day/';
/** Lowest overall jury score (out of 10) a Site of the Day needs to be kept. */
export const AWWWARDS_MIN_SCORE = 7.4;
/** How far back award dates reach: a weekly run plus a few days of overlap. */
export const AWWWARDS_LOOKBACK_DAYS = 10;
const AWWWARDS_BASE = 'https://www.awwwards.com';
const FETCH_TIMEOUT_MS = 12_000;
const SCORE_CONCURRENCY = 5;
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

/** Cards awarded on or after `now - AWWWARDS_LOOKBACK_DAYS`. Undated cards are dropped. */
export function recentCards(cards: AwwwardsCard[], now: Date = new Date()): AwwwardsCard[] {
  const cutoff = now.getTime() - AWWWARDS_LOOKBACK_DAYS * 24 * 60 * 60 * 1000;
  return cards.filter((c) => c.awardedAt != null && c.awardedAt.getTime() >= cutoff);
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

/**
 * Fetch a page directly, falling back to Firecrawl when the direct fetch fails
 * or `isValid` rejects what came back (a bot-challenge page). Once a direct
 * fetch has been refused, `state.direct` is cleared so later pages skip it.
 */
async function fetchPage(
  url: string,
  isValid: (html: string) => boolean,
  state: { direct: boolean },
): Promise<string> {
  let directErr: unknown = null;
  if (state.direct) {
    try {
      const html = await fetchDirect(url);
      if (isValid(html)) return html;
      directErr = new Error(`Awwwards page had no expected content: ${url}`);
    } catch (err) {
      directErr = err;
    }
    state.direct = false;
  }
  const firecrawl = await firecrawlFetcher();
  if (!firecrawl) throw directErr ?? new Error('Awwwards fetch refused and Firecrawl is not configured');
  const html = await firecrawl(url);
  if (!isValid(html)) throw new Error(`Awwwards page had no expected content: ${url}`);
  return html;
}

async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return results;
}

export async function fetchAwwwardsSotd(limit = 30, now: Date = new Date()): Promise<RawCandidate[]> {
  const state = { direct: true };
  const listing = await fetchPage(
    AWWWARDS_SOTD_URL,
    (html) => html.includes('data-collectable-model-value='),
    state,
  );
  // The listing is newest first.
  const cards = recentCards(parseAwwwardsListing(listing), now).slice(0, Math.max(limit, 1));

  const scores = await mapWithConcurrency(cards, SCORE_CONCURRENCY, async (card) => {
    try {
      const page = await fetchPage(card.awwwardsUrl, (html) => parseAwwwardsScore(html) != null, state);
      return parseAwwwardsScore(page);
    } catch (err) {
      // One unreadable page drops that site, not the whole run.
      console.warn(`[discovery] awwwards score unavailable for ${card.slug}:`, err instanceof Error ? err.message : err);
      return null;
    }
  });

  const kept = cards.flatMap((card, i) => {
    const score = scores[i];
    return score != null && score >= AWWWARDS_MIN_SCORE ? [cardToCandidate(card, score)] : [];
  });
  console.info(
    `[discovery] awwwards: ${cards.length} recent winners, ${kept.length} scored ${AWWWARDS_MIN_SCORE} or more`,
  );
  return kept;
}
