/**
 * GET /llms.txt
 *
 * The emerging llms.txt convention (https://llmstxt.org): a plain-text,
 * markdown-formatted map of the site for LLMs and AI crawlers. Lists every
 * published DESIGN.md and links each to its clean-markdown representation
 * (/library/[slug]/raw), so an agent can discover and ingest the whole library
 * without executing JavaScript.
 */
import { listAllPublishedBundles } from '@/lib/db/queries/bundles';
import { BUSINESS_TYPES, INDUSTRIES, humanizeSlug } from '@/lib/ai/business-profile';

// Refresh hourly so newly published skills appear in the listing.
export const revalidate = 3600;

const BASE = 'https://uiuxskills.com';

function truncate(text: string, max = 160): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

export async function GET() {
  const bundles = await listAllPublishedBundles();

  const skillLines = bundles.map((b) => {
    const tools = b.compatibleTools.length > 0 ? ` (tools: ${b.compatibleTools.join(', ')})` : '';
    const desc = b.description ? `: ${truncate(b.description)}` : '';
    const biz = b.businessProfile;
    const business = biz
      ? ` [${[humanizeSlug(biz.type), humanizeSlug(biz.industry)].filter((x) => x !== 'other').join(', ')}${biz.niche ? `: ${truncate(biz.niche, 80)}` : ''}]`
      : '';
    return `- [${b.title}](${BASE}/library/${b.slug}/raw)${business}${desc}${tools}`;
  });

  const doc = [
    '# UIUXskills',
    '',
    '> DESIGN.md files for over 250 websites, each with a companion prompt. A DESIGN.md records a site\'s colours, type, spacing and components as rules AI coding tools (Claude, Cursor, Codex, Lovable, Figma Make) can follow. Entries are reconstructions based on public websites, not official brand files.',
    '',
    'Browse a searchable library of DESIGN.md files, or generate a new one from a URL. Every entry has a clean-markdown summary — append `/raw` to any library URL (already done in the links below). It holds the metadata and the opening of the DESIGN.md; the full spec and companion prompt need a free account on the site.',
    '',
    '## Find a design by kind of business',
    '',
    'Each entry notes the business behind it (in brackets below, and in full on its /raw page). To list entries for one kind of business, call the search API:',
    '',
    `- \`${BASE}/api/search?type=<type>\` — types: ${BUSINESS_TYPES.join(', ')}`,
    `- \`${BASE}/api/search?industry=<industry>\` — industries: ${INDUSTRIES.join(', ')}`,
    `- Add \`q=<words>\` to search text as well, e.g. \`${BASE}/api/search?q=booking&industry=health-wellness\`. Results are JSON: slug, title, description, businessType, industry, niche.`,
    '',
    '## DESIGN.md files',
    '',
    ...(skillLines.length > 0 ? skillLines : ['- (Nothing published yet.)']),
    '',
    '## Site',
    '',
    `- [Library](${BASE}/library): browse and search every DESIGN.md`,
    `- [Generate a DESIGN.md](${BASE}/generate): create a new one from a URL`,
    `- [Attribution & licensing](${BASE}/legal/attribution): how sources are credited`,
    '',
  ].join('\n');

  return new Response(doc, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400',
    },
  });
}
