/**
 * Awwwards "Sites of the Day" source adapter.
 *
 * Every Site of the Day has already been judged on its design by the Awwwards
 * jury, so this source brings in what Hacker News and GitHub rarely do:
 * visually deliberate brand, agency and campaign sites.
 *
 * Awwwards has no API or feed, so this reads the public listing page:
 *   https://www.awwwards.com/websites/sites_of_the_day/
 * Each card is an `<li data-collectable-model-value="{json}">` whose JSON holds
 * the id, title, tags and award date. The card's "visit" button
 * (`data-controller="visit-count"`) links to the live site, which becomes the
 * candidate URL. The card's avatar link credits the agency or designer.
 *
 * The page is fetched directly first. If that is refused (bot protection) and
 * a Firecrawl key is configured, it is fetched once through Firecrawl instead
 * (one credit a week). Parsing is split from fetching so the mapper stays pure
 * and testable.
 */
import type { RawCandidate } from './types';

export const AWWWARDS_SOTD_URL = 'https://www.awwwards.com/websites/sites_of_the_day/';
const AWWWARDS_BASE = 'https://www.awwwards.com';
// Short enough that a Firecrawl fallback (38s cap) still fits the 60s worker.
const FETCH_TIMEOUT_MS = 12_000;
const MAX_TAGS = 12;
// A browser-like request: the listing is a normal public page.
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

/** Map the Sites of the Day listing HTML into candidates. Pure — no network. */
export function parseAwwwardsSotd(html: string): RawCandidate[] {
  if (!html) return [];
  const out: RawCandidate[] = [];
  const seen = new Set<string>();
  // Each chunk after the split starts at one card's model and runs to the next.
  const chunks = html.split(/\sdata-collectable-model-value="/).slice(1);
  for (const chunk of chunks) {
    const end = chunk.indexOf('"');
    if (end < 0) continue;
    const model = parseModel(chunk.slice(0, end));
    if (!model || model.id == null) continue;
    if (model.type && model.type !== 'submission') continue;
    const sourceId = String(model.id);
    if (seen.has(sourceId)) continue;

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
    const tags = Array.isArray(model.tags)
      ? model.tags.filter((t): t is string => typeof t === 'string').slice(0, MAX_TAGS)
      : [];

    seen.add(sourceId);
    out.push({
      sourceId,
      sourceUrl: siteUrl,
      rawContent: JSON.stringify({
        title: model.title ?? null,
        award: 'Awwwards Site of the Day',
        tags,
        awwwardsUrl: model.slug ? `${AWWWARDS_BASE}/sites/${model.slug}` : null,
        awardedAt:
          typeof model.createdAt === 'number' ? new Date(model.createdAt * 1000).toISOString() : null,
      }),
      authorHandle: authorName ? decodeEntities(authorName).trim() || null : null,
      authorUrl,
    });
  }
  return out;
}

async function fetchListingDirect(): Promise<string> {
  const res = await fetch(AWWWARDS_SOTD_URL, {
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

async function fetchListingHtml(): Promise<string> {
  try {
    const html = await fetchListingDirect();
    // A challenge page has no cards; treat it like a refusal.
    if (html.includes('data-collectable-model-value=')) return html;
    throw new Error('Awwwards page had no site cards');
  } catch (directErr) {
    // Imported lazily so the pure parser (and its tests) never load env.
    const { scrapeRawHtml, firecrawlConfigured } = await import('@/lib/ai/firecrawl');
    if (!firecrawlConfigured()) throw directErr;
    return scrapeRawHtml(AWWWARDS_SOTD_URL);
  }
}

export async function fetchAwwwardsSotd(limit = 30): Promise<RawCandidate[]> {
  const html = await fetchListingHtml();
  // The listing is newest first.
  return parseAwwwardsSotd(html).slice(0, Math.max(limit, 1));
}
