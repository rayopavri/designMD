/**
 * GitHub source adapter: recently created, fast-rising repositories that
 * point at their own website.
 *
 * GitHub has no official "trending" API, so this uses the keyless repository
 * search API (10 requests/minute unauthenticated; a weekly run makes one):
 *   https://api.github.com/search/repositories?q=created:>=DATE stars:>=N&sort=stars
 *
 * A repo page is GitHub's chrome, not the product's design, so only repos with
 * a `homepage` (the project's own site) are kept, and that homepage becomes
 * the candidate URL. Forks, archived repos and repos whose homepage points back
 * at github.com are skipped. Parsing is split from fetching so the mapper
 * stays pure and testable.
 */
import type { RawCandidate } from './types';

interface GitHubOwner {
  login?: string | null;
  html_url?: string | null;
}

interface GitHubRepo {
  id?: number | null;
  full_name?: string | null;
  description?: string | null;
  homepage?: string | null;
  html_url?: string | null;
  stargazers_count?: number | null;
  language?: string | null;
  topics?: string[] | null;
  created_at?: string | null;
  fork?: boolean | null;
  archived?: boolean | null;
  owner?: GitHubOwner | null;
  license?: { spdx_id?: string | null } | null;
}

interface GitHubSearchResponse {
  items?: GitHubRepo[];
}

const SEARCH_ENDPOINT = 'https://api.github.com/search/repositories';
const FETCH_TIMEOUT_MS = 15_000;
/** How far back "recently created" reaches. */
export const GITHUB_LOOKBACK_DAYS = 14;
/** Minimum stars for a repo to count as a signal rather than noise. */
export const GITHUB_MIN_STARS = 50;

/** Homepage values that are a real http(s) site, not another GitHub page. */
function productHomepage(raw: string | null | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  const withScheme = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const host = url.hostname.toLowerCase();
    if (host === 'github.com' || host.endsWith('.github.com')) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** Map a raw search response into candidates. Pure — no network. */
export function parseGitHubSearch(data: GitHubSearchResponse): RawCandidate[] {
  if (!data || !Array.isArray(data.items)) return [];
  const out: RawCandidate[] = [];
  for (const repo of data.items) {
    if (repo.id == null || repo.fork || repo.archived) continue;
    const homepage = productHomepage(repo.homepage);
    if (!homepage) continue;
    const spdx = repo.license?.spdx_id;
    out.push({
      sourceId: String(repo.id),
      sourceUrl: homepage,
      rawContent: JSON.stringify({
        title: repo.full_name ?? null,
        description: repo.description ?? null,
        stars: repo.stargazers_count ?? null,
        language: repo.language ?? null,
        topics: Array.isArray(repo.topics) ? repo.topics.slice(0, 10) : [],
        repoUrl: repo.html_url ?? null,
        createdAt: repo.created_at ?? null,
      }),
      authorHandle: repo.owner?.login ?? null,
      authorUrl: repo.owner?.html_url ?? null,
      license: spdx && spdx !== 'NOASSERTION' ? spdx : null,
    });
  }
  return out;
}

/** The search query string for repos created since `now - lookback`. */
export function githubSearchQuery(now: Date = new Date()): string {
  const since = new Date(now.getTime() - GITHUB_LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
  const day = since.toISOString().slice(0, 10);
  return `created:>=${day} stars:>=${GITHUB_MIN_STARS} fork:false archived:false`;
}

export async function fetchGitHubRising(limit = 30): Promise<RawCandidate[]> {
  // Ask for more than `limit`: many rising repos have no homepage.
  const perPage = Math.min(Math.max(limit * 2, 1), 100);
  const params = new URLSearchParams({
    q: githubSearchQuery(),
    sort: 'stars',
    order: 'desc',
    per_page: String(perPage),
  });
  const res = await fetch(`${SEARCH_ENDPOINT}?${params.toString()}`, {
    headers: {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      // GitHub rejects API requests without a User-Agent.
      'user-agent': 'uiuxskills-discovery',
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`GitHub search failed: ${res.status}`);
  }
  const data = (await res.json()) as GitHubSearchResponse;
  return parseGitHubSearch(data).slice(0, limit);
}
