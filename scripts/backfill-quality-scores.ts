/**
 * Re-scores existing bundles with the Jev quality score, replacing the old
 * coverage score (and its per-section columns) and adding the quality report
 * to review_notes. Does not rewrite any DESIGN.md.
 *
 * Cost: about $0.0003 of TypeSafe credit per bundle.
 *
 * Modes:
 *   (default)   dry-run — prints old → new, writes nothing.
 *   --write     persist the new scores.
 *   --slug=foo  only this bundle.
 *
 *   pnpm tsx scripts/backfill-quality-scores.ts
 *   pnpm tsx scripts/backfill-quality-scores.ts --write
 *
 * Requires .env.local with DATABASE_URL and TYPESAFE_API_KEY. On corporate
 * WiFi the DB ports (5432/6543) are blocked — tether to a phone hotspot first.
 */
import { config } from 'dotenv';
config({ path: '.env.local', override: true });

const WRITE = process.argv.includes('--write');
const SLUG = process.argv.find((a) => a.startsWith('--slug='))?.slice('--slug='.length);

async function main() {
  const { and, eq, isNotNull, ne } = await import('drizzle-orm');
  const { db } = await import('../src/lib/db/client');
  const { bundles } = await import('../src/lib/db/schema');
  const { evaluateDesignMd, sectionScores } = await import('../src/lib/quality/evaluate-design-md');
  const { jevClientFromEnv, renderQualitySummary } = await import('../src/lib/quality/server');
  const { jevCostUsd } = await import('../src/lib/quality/jev-client');

  const jev = jevClientFromEnv(30_000);
  if (!jev) throw new Error('TYPESAFE_API_KEY is not set');

  const rows = await db
    .select({ id: bundles.id, slug: bundles.slug, designMd: bundles.designMd, score: bundles.coverageScore, reviewNotes: bundles.reviewNotes })
    .from(bundles)
    .where(and(ne(bundles.status, 'archived'), isNotNull(bundles.designMd), ...(SLUG ? [eq(bundles.slug, SLUG)] : [])));

  let tokens = 0;
  for (const row of rows) {
    try {
      const report = await evaluateDesignMd(row.designMd ?? '', jev);
      tokens += report.inputTokens;
      const s = sectionScores(report);
      console.log(`${row.slug.padEnd(28)} ${String(row.score ?? '—').padStart(3)} → ${report.score}`);
      if (!WRITE) continue;
      const lintPart = (row.reviewNotes ?? '').split('\n\nQuality:')[0];
      await db
        .update(bundles)
        .set({
          coverageScore: report.score,
          ...(s.colors !== undefined ? { coverageColors: s.colors } : {}),
          ...(s.typography !== undefined ? { coverageTypography: s.typography } : {}),
          ...(s.layout !== undefined ? { coverageLayout: s.layout } : {}),
          ...(s.elevation !== undefined ? { coverageElevation: s.elevation } : {}),
          ...(s.shapes !== undefined ? { coverageShapes: s.shapes } : {}),
          ...(s.components !== undefined ? { coverageComponents: s.components } : {}),
          ...(s.dosDonts !== undefined ? { coverageDosDonts: s.dosDonts } : {}),
          reviewNotes: `${lintPart}\n\n${renderQualitySummary({ report })}`.trim(),
        })
        .where(eq(bundles.id, row.id));
    } catch (err) {
      console.error(`${row.slug}: failed`, err instanceof Error ? err.message : err);
    }
  }
  console.log(`\n${rows.length} bundles, ${tokens} input tokens ≈ $${jevCostUsd(tokens).toFixed(4)}${WRITE ? '' : ' (dry run)'}`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
