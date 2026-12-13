/**
 * Backfill: fills bundles.business_profile (what the business behind a design
 * is and sells) for bundles generated before profiles existed. New
 * generations get the profile from the main extraction call.
 *
 * Per bundle: one markdown-only Firecrawl scrape of the source URL (1 credit)
 * and one Gemini Flash-Lite text call. When the scrape fails, the stored
 * title and description are used instead.
 *
 * Two modes:
 *   DATABASE_URL set:   reads bundles with no profile (published, pending
 *                       review and drafts with a source URL) and writes back.
 *   --in rows.json --out profiles.json:
 *                       no database; rows are [{id, slug, source_url, title,
 *                       description}], output is [{id, slug, profile, from}].
 * Options: --limit N, --concurrency N (default 4), --dry-run (DB mode: no writes).
 * Behind an HTTPS proxy add NODE_USE_ENV_PROXY=1. Idempotent: only NULL rows
 * are read, and a NULL result is left NULL.
 */
import { config } from 'dotenv';
config({ path: '.env.local' });

import { readFileSync, writeFileSync } from 'node:fs';
import type { BusinessProfile } from '../src/lib/ai/business-profile';

interface Row {
  id: string;
  slug: string;
  source_url: string | null;
  title: string | null;
  description: string | null;
}

interface Outcome {
  id: string;
  slug: string;
  profile: BusinessProfile | null;
  from: 'page' | 'stored-text' | 'none';
  error?: string;
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function profileFor(row: Row): Promise<Outcome> {
  const { scrapeMarkdown } = await import('../src/lib/ai/firecrawl');
  const { extractBusinessProfile } = await import('../src/lib/ai/gemini');
  const url = row.source_url;
  let scrapeError: string | undefined;
  if (url) {
    try {
      const page = await scrapeMarkdown(url);
      const profile = await extractBusinessProfile({
        url,
        title: page.title ?? row.title,
        description: page.description ?? row.description,
        markdown: page.markdown,
      });
      if (profile) return { id: row.id, slug: row.slug, profile, from: 'page' };
    } catch (err) {
      scrapeError = err instanceof Error ? err.message.slice(0, 200) : String(err);
    }
  }
  // Fallback: what we already stored about the site.
  const text = [row.title, row.description].filter(Boolean).join('\n\n');
  if (text.length >= 40) {
    try {
      const profile = await extractBusinessProfile({
        url: url ?? `https://uiuxskills.com/library/${row.slug}`,
        title: row.title,
        description: row.description,
        markdown: text,
      });
      if (profile) return { id: row.id, slug: row.slug, profile, from: 'stored-text', error: scrapeError };
    } catch (err) {
      scrapeError = err instanceof Error ? err.message.slice(0, 200) : String(err);
    }
  }
  return { id: row.id, slug: row.slug, profile: null, from: 'none', error: scrapeError };
}

async function runAll(rows: Row[], concurrency: number, onDone: (o: Outcome) => Promise<void>): Promise<Outcome[]> {
  const out: Outcome[] = [];
  let next = 0;
  async function worker() {
    while (next < rows.length) {
      const row = rows[next++];
      const o = await profileFor(row);
      out.push(o);
      await onDone(o);
      const p = o.profile;
      console.log(
        `${out.length}/${rows.length} ${row.slug}: ${p ? `${p.type} / ${p.industry} — ${p.niche}` : 'no profile'} (${o.from})${o.error ? ` [${o.error}]` : ''}`,
      );
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, rows.length) }, worker));
  return out;
}

void (async () => {
  const limit = Number(arg('limit') ?? Infinity);
  const concurrency = Math.max(1, Number(arg('concurrency') ?? 4));
  const inFile = arg('in');
  const outFile = arg('out');

  if (inFile) {
    if (!outFile) throw new Error('--in needs --out');
    const rows = (JSON.parse(readFileSync(inFile, 'utf8')) as Row[]).slice(0, limit);
    const out = await runAll(rows, concurrency, async () => {});
    writeFileSync(outFile, JSON.stringify(out, null, 1));
    console.log(`\nWrote ${out.length} results to ${outFile}: ${out.filter((o) => o.profile).length} with a profile.`);
    return;
  }

  const DATABASE_URL = process.env.DATABASE_URL;
  if (!DATABASE_URL) throw new Error('Set DATABASE_URL, or use --in rows.json --out profiles.json');
  const postgres = (await import('postgres')).default;
  const sql = postgres(DATABASE_URL, { prepare: !DATABASE_URL.includes(':6543'), max: 1 });
  const dryRun = process.argv.includes('--dry-run');
  try {
    const rows = await sql<Row[]>`
      SELECT id, slug, source_url, title, description FROM bundles
      WHERE business_profile IS NULL
        AND status IN ('published', 'pending_review', 'personal')
        AND (source_url IS NOT NULL OR length(coalesce(description, '')) >= 40)
      ORDER BY status = 'published' DESC, published_at DESC NULLS LAST
    `;
    const picked = rows.slice(0, limit);
    console.log(`${picked.length} bundles to profile${dryRun ? ' (dry run)' : ''}`);
    const out = await runAll(picked, concurrency, async (o) => {
      if (dryRun || !o.profile) return;
      await sql`UPDATE bundles SET business_profile = ${sql.json(o.profile as never)} WHERE id = ${o.id} AND business_profile IS NULL`;
    });
    console.log(`\nDone: ${out.filter((o) => o.profile).length}/${out.length} profiled.`);
  } finally {
    await sql.end();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
