/**
 * GET /library/[slug]/raw
 *
 * The clean-markdown representation of a published design skill: the DESIGN.md
 * spec plus its companion prompt, wrapped in a small metadata header. This is
 * the endpoint AI crawlers/agents (and the `text/markdown` alternate on the
 * detail page + llms.txt) point at — plain text, no JS, trivially ingestible
 * and citable. Only published bundles are served; drafts 404.
 */
import { getVisibleBundleBySlug } from '@/lib/db/queries/bundles';

// Refresh hourly; the underlying spec changes infrequently.
export const revalidate = 3600;

interface RouteContext {
  params: Promise<{ slug: string }>;
}

export async function GET(_req: Request, ctx: RouteContext) {
  const { slug } = await ctx.params;
  if (!slug || slug.length > 200) {
    return new Response('Invalid slug', { status: 400 });
  }

  const bundle = await getVisibleBundleBySlug(slug);
  if (!bundle || bundle.status !== 'published') {
    return new Response('Not found', { status: 404 });
  }

  const canonical = `https://uiuxskills.com/library/${slug}`;
  const tools = bundle.compatibleTools.length > 0 ? bundle.compatibleTools.join(', ') : '—';

  const header = [
    `# ${bundle.title} — Design System`,
    '',
    `> ${bundle.description}`,
    '',
    `- **Canonical:** ${canonical}`,
    bundle.sourceUrl ? `- **Source:** ${bundle.sourceUrl}` : null,
    bundle.primaryCategoryName ? `- **Category:** ${bundle.primaryCategoryName}` : null,
    `- **Compatible tools:** ${tools}`,
    bundle.coverageScore != null
      ? `- **Quality score:** ${bundle.coverageScore}/100 (how concrete and usable each section is; not a check that every value matches the site)`
      : null,
    `- **License:** ${bundle.license ?? 'none stated (an AI reconstruction for reference, not affiliated with the brand)'}`,
    `- **Last updated:** ${bundle.updatedAt.toISOString()}`,
  ]
    .filter(Boolean)
    .join('\n');

  const sections = [header, '', '---', ''];

  if (bundle.designMd) {
    sections.push(bundle.designMd.trim(), '');
  } else {
    sections.push('_The DESIGN.md for this skill is still being generated._', '');
  }

  // Only a finished companion: a pending or failed one still holds the
  // placeholder text, which must never reach an AI tool as if it were real.
  if (bundle.companionPrompt && bundle.companionStatus === 'ready') {
    sections.push('---', '', '## Companion prompt', '', bundle.companionPrompt.trim(), '');
  }

  const body = sections.join('\n');

  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      // Short edge cache: an unpublished or deleted design skill must stop
      // being served within minutes, not a day.
      'Cache-Control': 'public, max-age=0, s-maxage=300, stale-while-revalidate=300',
    },
  });
}
