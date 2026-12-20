/**
 * "Similar websites" (getRelatedBundles) against a real Postgres.
 *
 * The query builds its ORDER BY from whatever the source entry has (industry,
 * design styles), so a bad combination only fails in Postgres: a constant `0`
 * in ORDER BY is read as a column position and rejected, which broke every
 * entry without an industry (2026-12-20). Each case here runs the real SQL.
 *
 * Run against a THROWAWAY database only: it inserts rows. See core.check.ts.
 */
import assert from 'node:assert/strict';
import { sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { getRelatedBundles } from '@/lib/db/queries/bundles';

const q = async <T = Record<string, unknown>>(s: ReturnType<typeof sql>) => (await db.execute(s)).rows as T[];

async function main() {
  const [a, b] = await q<{ id: string }>(sql`SELECT id FROM categories WHERE level = 1 ORDER BY sort_order LIMIT 2`);
  assert.ok(a && b, 'the seed migration creates categories');

  let day = 0;
  const mk = async (
    slug: string,
    opts: { status?: string; category?: string | null; industry?: string; styles?: string[] } = {},
  ) => {
    day += 1;
    const profile = opts.industry ? JSON.stringify({ industry: opts.industry }) : null;
    const styles = `{${(opts.styles ?? []).join(',')}}`;
    await q(sql`INSERT INTO bundles (slug, title, description, companion_prompt, status, primary_category_id,
        design_style, business_profile, published_at)
      VALUES (${slug}, ${slug}, 'd', 'p', ${opts.status ?? 'published'}::bundle_status, ${opts.category === undefined ? a.id : opts.category},
        ${styles}::text[], ${profile}::jsonb, now() - make_interval(days => ${100 - day}))`);
  };
  const slugs = (r: Awaited<ReturnType<typeof getRelatedBundles>>) => r.items.map((i) => i.slug);

  // Same category as the sources, published oldest → newest.
  await mk('rel-old', { styles: ['minimal'] });
  await mk('rel-travel', { industry: 'travel-hospitality' });
  await mk('rel-bold', { styles: ['bold'] });
  await mk('rel-new');
  await mk('rel-draft', { status: 'personal' });
  // Other category: only reachable through a shared industry.
  await mk('rel-travel-elsewhere', { category: b.id, industry: 'travel-hospitality' });
  await mk('rel-elsewhere', { category: b.id });

  // ── No industry, with styles: the case that failed with ORDER BY 0 ──
  await mk('src-no-industry', { styles: ['bold', 'minimal'] });
  const noIndustry = await getRelatedBundles('src-no-industry');
  assert.equal(noIndustry.sourceIndustry, null);
  assert.deepEqual(
    slugs(noIndustry),
    ['rel-bold', 'rel-old', 'rel-new', 'rel-travel'],
    'shared style first, then newest; same category only; no drafts, no self',
  );

  // ── "other" counts as no industry ──
  await mk('src-other', { industry: 'other' });
  const other = await getRelatedBundles('src-other');
  assert.equal(other.sourceIndustry, null);
  assert.deepEqual(slugs(other), ['src-no-industry', 'rel-new', 'rel-bold', 'rel-travel', 'rel-old'], 'newest first');

  // ── No industry, no styles ──
  await mk('src-plain');
  assert.deepEqual(
    slugs(await getRelatedBundles('src-plain')),
    ['src-other', 'src-no-industry', 'rel-new', 'rel-bold', 'rel-travel', 'rel-old'],
  );

  // ── With an industry: same industry first, across categories ──
  await mk('src-travel', { industry: 'travel-hospitality', styles: ['minimal'] });
  const travel = await getRelatedBundles('src-travel', 3);
  assert.equal(travel.sourceIndustry, 'travel-hospitality');
  assert.deepEqual(slugs(travel), ['rel-travel-elsewhere', 'rel-travel', 'src-no-industry'], 'industry, then shared style (newest), then limit');

  // ── Nothing to match on ──
  await mk('src-nothing', { category: null });
  assert.deepEqual(slugs(await getRelatedBundles('src-nothing')), []);
  assert.deepEqual(slugs(await getRelatedBundles('no-such-slug')), []);

  console.log('RELATED CHECKS PASSED');
  process.exit(0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
