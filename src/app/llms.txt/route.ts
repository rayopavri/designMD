/**
 * GET /llms.txt
 *
 * The emerging llms.txt convention (https://llmstxt.org): a plain-text,
 * markdown-formatted map of the site for LLMs and AI crawlers. Lists every
 * published design skill and links each to its clean-markdown representation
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
    '> Design skills paired with companion Claude prompts. Each design skill is a DESIGN.md spec plus a companion system prompt that makes AI coding tools (Claude, Cursor, Lovable, Figma Make) generate on-brand UI for a specific brand or design system.',
    '',
    'Browse a searchable library of design skills, or generate a new one from any URL. Every skill has a clean-markdown summary — append `/raw` to any library URL (already done in the links below). It holds the metadata and the opening of the DESIGN.md; the full spec and companion prompt need a free account on the site.',
    '',
    '## Find a design by kind of business',
    '',
    'Each skill notes the business behind it (in brackets below, and in full on its /raw page). To list skills for one kind of business, call the search API:',
    '',
    `- \`${BASE}/api/search?type=<type>\` — types: ${BUSINESS_TYPES.join(', ')}`,
    `- \`${BASE}/api/search?industry=<industry>\` — industries: ${INDUSTRIES.join(', ')}`,
    `- Add \`q=<words>\` to search text as well, e.g. \`${BASE}/api/search?q=booking&industry=health-wellness\`. Results are JSON: slug, title, description, businessType, industry, niche.`,
    '',
    '## Design skills',
    '',
    ...(skillLines.length > 0 ? skillLines : ['- (No published design skills yet.)']),
    '',
    '## Site',
    '',
    `- [Design skill library](${BASE}/library): browse and search every design skill`,
    `- [Generate a design skill](${BASE}/generate): create a new one from any URL`,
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
