/**
 * GET /library/[slug]/raw
 *
 * The clean-markdown summary of a published design skill: a small metadata
 * header plus the opening lines of its DESIGN.md. This is
 * the endpoint AI crawlers/agents (and the `text/markdown` alternate on the
 * detail page + llms.txt) point at — plain text, no JS, trivially ingestible
 * and citable. Only published bundles are served; drafts 404.
 *
 * Always the signed-out version (the DESIGN.md teaser, no companion prompt):
 * one public, cacheable URL must never carry two versions. Signed-in people
 * get the full files from the detail page. See `@/lib/bundles/gate`.
 */
import { getVisibleBundleBySlug } from '@/lib/db/queries/bundles';
import { designMdTeaser } from '@/lib/bundles/gate';
import { businessProfileMarkdown } from '@/lib/ai/business-profile';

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

  const sections = [header, ''];
  // What the source business is and sells, for agents matching designs to a
  // kind of business. Taken from the site's own copy.
  const business = businessProfileMarkdown(bundle.businessProfile);
  if (business.length > 0) sections.push('## The business behind this design', '', ...business, '');
  sections.push('---', '');

  if (bundle.designMd) {
    const lineCount = bundle.designMd.trim().split('\n').length;
    sections.push(
      designMdTeaser(bundle.designMd.trim()),
      '',
      '---',
      '',
      `_This is the opening of a ${lineCount}-line DESIGN.md. The full spec and its companion prompt are free with an account: sign in at ${canonical}_`,
      '',
    );
  } else {
    sections.push('_The DESIGN.md for this skill is still being generated._', '');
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
