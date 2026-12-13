/**
 * Generation benchmark: runs a fixed set of sites through the pipeline
 * (scrape → computed styles → Gemini extraction → orphan resolution →
 * DESIGN.md authoring → lint → Jev quality score) and records time, tokens and
 * quality per site. No database: nothing is written and no job rows are made.
 *
 * Use it to prove a pipeline change helps: run once on the old code and once
 * on the new, then compare. A change should hold or raise the Jev score while
 * cutting time or tokens.
 *
 * Usage:
 *   pnpm bench --label before                    # default site list
 *   pnpm bench --label after --urls a.com,b.com  # your own list
 *   pnpm bench --compare bench-results/before.json bench-results/after.json
 *
 * Options:
 *   --label <name>        names the result file (default: timestamp)
 *   --urls <a,b,...>      comma-separated URLs instead of the default list
 *   --concurrency <n>     sites in parallel (default 1; Firecrawl Hobby allows 5
 *                         concurrent scrapes and one site uses up to 5)
 *
 * Needs FIRECRAWL_API_KEY and GEMINI_API_KEY (from .env.local). Without
 * TYPESAFE_API_KEY the Jev score is skipped. Each site spends Firecrawl credits
 * (primary scrape + map + subpage batch) and one Gemini extraction + author call.
 *
 * Not covered: the Jev screenshot token check, the companion prompt and the
 * background refine loop. Those run after the steps measured here.
 *
 * To compare two versions of the code, run the old one from a worktree:
 *   git worktree add ../designmd-before <old-sha>
 *   cp .env.local ../designmd-before/ && cd ../designmd-before && pnpm install
 *   pnpm bench --label before   (then copy bench-results/before.json back)
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { config } from 'dotenv';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

config({ path: path.resolve(process.cwd(), '.env.local'), override: true });
// env.ts requires a DATABASE_URL at import; the benchmark never connects.
process.env.DATABASE_URL ||= 'postgresql://localhost:5432/bench_unused';

const DEFAULT_URLS = [
  'https://linear.app', // dark, custom design system
  'https://stripe.com', // gradient-heavy marketing
  'https://vercel.com', // Tailwind, monochrome
  'https://ui.shadcn.com', // shadcn variables
  'https://mui.com', // MUI
  'https://tailwindcss.com', // Tailwind v4 variables
  'https://www.framer.com', // Framer-built
  'https://webflow.com', // Webflow-built
  'https://www.notion.com', // illustration-led
  'https://www.airbnb.com', // product UI, photography
  'https://www.duolingo.com', // playful
  'https://developer.mozilla.org', // text-heavy docs
  'https://bruno-simon.com', // WebGL canvas, little CSS
];

const OUT_DIR = path.resolve(process.cwd(), 'bench-results');
let runLabel = 'run';

interface PerfLine {
  stage: string;
  outcome: string;
  ms: number;
  fields: Record<string, string>;
}

interface SiteResult {
  url: string;
  ok: boolean;
  failedAt?: string;
  error?: string;
  ms: { total: number; scrape?: number; extract?: number; author?: number; lint?: number; jev?: number };
  tokens: {
    extractPrompt?: number;
    extractThoughts?: number;
    extractOutput?: number;
    authorPrompt?: number;
    authorThoughts?: number;
    authorOutput?: number;
  };
  scrape?: { markdownChars: number; htmlChars: number; subpages: number; hasScreenshot: boolean; hasBranding: boolean; views?: string };
  measured?: { present: boolean; ms?: number; chars?: number; absent?: number; mobileRows?: number; upgraded?: number; downgraded?: number };
  brand?: { colors: number; typography: number; components: number; spacing: number; rounded: number; motion: number };
  designMd?: { chars: number; sections: number; optional?: number };
  lint?: { errors: number; warnings: number };
  jev?: { score: number; sections: Record<string, number> };
  perf: PerfLine[];
}

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    if (key === 'compare') {
      out.compareA = argv[++i] ?? '';
      out.compareB = argv[++i] ?? '';
      continue;
    }
    out[key] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
  }
  return out;
}

const PERF_RE = /^\[perf\] (\S+) (\S+) (\d+)ms ?(.*)$/;

function parsePerf(line: string): PerfLine | null {
  const m = PERF_RE.exec(line);
  if (!m) return null;
  const fields: Record<string, string> = {};
  for (const pair of m[4].split(' ')) {
    const eq = pair.indexOf('=');
    if (eq > 0) fields[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  return { stage: m[1], outcome: m[2], ms: Number(m[3]), fields };
}

const num = (v: string | undefined) => (v === undefined || v === '' ? undefined : Number(v));

/**
 * perf() writes through console.log. Each site runs inside its own async
 * context, so a line goes only to the site whose work produced it, also with
 * concurrency > 1.
 */
const siteContext = new AsyncLocalStorage<PerfLine[]>();
const originalLog = console.log.bind(console);
console.log = (...args: unknown[]) => {
  const first = typeof args[0] === 'string' ? args[0] : '';
  const parsed = parsePerf(first);
  if (parsed) {
    siteContext.getStore()?.push(parsed);
    return;
  }
  originalLog(...args);
};

async function runSite(url: string): Promise<SiteResult> {
  const { scrapeUrlSmart } = await import('../src/lib/ai/firecrawl');
  const { extractComputedStyles } = await import('../src/lib/generator/extract-computed-styles');
  const { extractBrandFromMarkdown } = await import('../src/lib/ai/gemini');
  const { resolveOrphans } = await import('../src/lib/generator/resolve-orphans');
  const { generateDesignMd } = await import('../src/lib/ai/generate-design-md');
  const { lintDesignMd } = await import('../src/lib/generator/lint-design-md');
  const { evaluateDesignMd, sectionScores } = await import('../src/lib/quality/evaluate-design-md');
  const { jevClientFromEnv } = await import('../src/lib/quality/server');
  const scrapeModule = (await import('../src/lib/generator/scrape-and-extract')) as {
    FRESH_RUN_SEARCH_QUERY?: string;
  };
  // Phase 2 modules: absent when this script runs on an older checkout.
  const analysis = await import('../src/lib/generator/measure-analysis').catch(() => null);
  const confidence = await import('../src/lib/generator/verify-confidence').catch(() => null);

  const perfLines: PerfLine[] = siteContext.getStore() ?? [];
  const result: SiteResult = { url, ok: false, ms: { total: 0 }, tokens: {}, perf: perfLines };
  const t0 = Date.now();
  let step = 'scrape';
  try {
    let t = Date.now();
    const scrape = await scrapeUrlSmart(url, { searchQuery: scrapeModule.FRESH_RUN_SEARCH_QUERY });
    result.ms.scrape = Date.now() - t;
    const batch = perfLines.find((p) => p.stage === 'scrape.batch' && p.outcome === 'ok');
    result.scrape = {
      markdownChars: scrape.markdown.length,
      htmlChars: scrape.html?.length ?? 0,
      subpages: num(batch?.fields.pages) ?? 0,
      hasScreenshot: Boolean(scrape.screenshotUrl),
      views: (scrape as { views?: Array<{ kind: string }> }).views?.map((v) => v.kind).join('+') ?? '',
      hasBranding: Boolean(scrape.branding),
    };

    step = 'extract';
    t = Date.now();
    const computed = extractComputedStyles(scrape.html ?? '');
    const measured = (scrape as { measured?: import('../src/lib/generator/measure-page').PageMeasurement | null }).measured ?? null;
    const mobileMeasured = (scrape as { mobileMeasured?: import('../src/lib/generator/measure-page').PageMeasurement | null }).mobileMeasured ?? null;
    const facts = measured && analysis ? analysis.analyzeMeasurement(measured, mobileMeasured) : null;
    result.measured = measured
      ? { present: true, ms: measured.ms, chars: JSON.stringify(measured).length, absent: facts?.absent.length, mobileRows: facts?.mobile?.rows.length ?? 0 }
      : { present: false };
    const extracted = await extractBrandFromMarkdown({
      url,
      title: scrape.title,
      description: scrape.description,
      markdown: scrape.markdown,
      screenshotUrl: scrape.screenshotUrl,
      // Extra labelled screenshots (absent on older checkouts).
      ...((scrape as { views?: Array<{ label: string; url: string }> }).views ? { views: (scrape as { views: Array<{ label: string; url: string }> }).views } : {}),
      computed,
      ...(facts && analysis ? { measuredFacts: analysis.factsForExtraction(facts) } : {}),
      branding: scrape.branding,
    });
    const { applyFontFeatures } = await import('../src/lib/generator/font-features');
    let brand = resolveOrphans(measured ? applyFontFeatures(extracted, measured) : extracted);
    if (measured && confidence) {
      const checked = confidence.verifyConfidence(
        brand,
        confidence.collectEvidence({ measurement: measured, computed, branding: scrape.branding }),
      );
      brand = checked.brand;
      result.measured = { ...result.measured, upgraded: checked.upgraded, downgraded: checked.downgraded };
    }
    result.ms.extract = Date.now() - t;
    (result as { business?: unknown }).business = (brand as { business?: unknown }).business ?? null;
    result.brand = {
      colors: brand.colors.length,
      typography: brand.typography.length,
      components: brand.components.length,
      spacing: brand.spacing.length,
      rounded: brand.rounded.length,
      motion: brand.motion?.length ?? 0,
    };

    step = 'author';
    t = Date.now();
    const generated = await generateDesignMd({
      brand,
      url,
      // Same cap the scrape worker applies before handing off (PHASE_2_MARKDOWN_CAP).
      scrapedMarkdown: scrape.markdown.slice(0, 40_000),
      language: scrape.language,
      ...(facts && analysis ? { measuredFacts: analysis.factsForAuthor(facts) } : {}),
    });
    result.ms.author = Date.now() - t;
    const md = generated.content;
    result.designMd = {
      chars: md.length,
      sections: (md.match(/^## /gm) ?? []).length,
      optional: (md.match(/^## (Motion|Responsive|Accessibility|Brand Assets)/gm) ?? []).length,
    };

    step = 'lint';
    t = Date.now();
    const lint = await lintDesignMd(md);
    result.ms.lint = Date.now() - t;
    result.lint = { errors: lint.counts.errors, warnings: lint.counts.warnings };

    const jev = jevClientFromEnv(30_000);
    if (jev) {
      step = 'jev';
      t = Date.now();
      const report = await evaluateDesignMd(md, jev);
      result.ms.jev = Date.now() - t;
      const sections: Record<string, number> = {};
      for (const [k, v] of Object.entries(sectionScores(report))) if (v !== undefined) sections[k] = v;
      result.jev = { score: report.score, sections };
    }

    const designDir = path.join(OUT_DIR, 'designs', runLabel);
    mkdirSync(designDir, { recursive: true });
    writeFileSync(path.join(designDir, `${new URL(url).hostname}.md`), md);
    result.ok = true;
  } catch (err) {
    result.failedAt = step;
    result.error = err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300);
  } finally {
    result.ms.total = Date.now() - t0;
  }

  const ex = perfLines.find((p) => /^extract\.(gemini|openrouter)$/.test(p.stage) && p.outcome === 'ok');
  const au = perfLines.find((p) => /^author\.(gemini|openrouter)$/.test(p.stage) && p.outcome === 'ok');
  result.tokens = {
    extractPrompt: num(ex?.fields.prompt),
    extractThoughts: num(ex?.fields.thoughts),
    extractOutput: num(ex?.fields.output),
    authorPrompt: num(au?.fields.prompt),
    authorThoughts: num(au?.fields.thoughts),
    authorOutput: num(au?.fields.output),
  };
  return result;
}

/** Remaining Firecrawl credits for the team, or null when unavailable. */
async function firecrawlCredits(): Promise<number | null> {
  try {
    const res = await fetch('https://api.firecrawl.dev/v2/team/credit-usage', {
      headers: { Authorization: `Bearer ${process.env.FIRECRAWL_API_KEY ?? ''}` },
    });
    const body = (await res.json()) as { data?: { remainingCredits?: number } };
    return typeof body.data?.remainingCredits === 'number' ? body.data.remainingCredits : null;
  } catch {
    return null;
  }
}

async function runAll(urls: string[], concurrency: number): Promise<SiteResult[]> {
  const results: SiteResult[] = new Array(urls.length);
  let next = 0;
  async function worker() {
    while (next < urls.length) {
      const i = next++;
      originalLog(`→ [${i + 1}/${urls.length}] ${urls[i]}`);
      results[i] = await siteContext.run([], () => runSite(urls[i]));
      const r = results[i];
      originalLog(
        r.ok
          ? `  ok ${(r.ms.total / 1000).toFixed(1)}s jev=${r.jev?.score ?? '–'} lintErrors=${r.lint?.errors} ` +
              `extractTokens=${r.tokens.extractPrompt ?? '?'}/${r.tokens.extractThoughts ?? '?'}/${r.tokens.extractOutput ?? '?'}`
          : `  FAILED at ${r.failedAt}: ${r.error}`,
      );
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  return results;
}

// ─── Summary + comparison ────────────────────────────────────

type MetricFn = (r: SiteResult) => number | undefined;

const METRICS: Array<[string, MetricFn]> = [
  ['jev score', (r) => r.jev?.score],
  ['lint errors', (r) => r.lint?.errors],
  ['total s', (r) => r.ms.total / 1000],
  ['scrape s', (r) => (r.ms.scrape === undefined ? undefined : r.ms.scrape / 1000)],
  ['extract s', (r) => (r.ms.extract === undefined ? undefined : r.ms.extract / 1000)],
  ['author s', (r) => (r.ms.author === undefined ? undefined : r.ms.author / 1000)],
  ['extract prompt tok', (r) => r.tokens.extractPrompt],
  ['extract thinking tok', (r) => r.tokens.extractThoughts],
  ['extract output tok', (r) => r.tokens.extractOutput],
  ['author prompt tok', (r) => r.tokens.authorPrompt],
  ['author thinking tok', (r) => r.tokens.authorThoughts],
  ['author output tok', (r) => r.tokens.authorOutput],
  ['subpages scraped', (r) => r.scrape?.subpages],
  ['measured (1=yes)', (r) => (r.measured ? Number(r.measured.present) : undefined)],
  ['measure ms', (r) => r.measured?.ms],
  ['mobile rows', (r) => r.measured?.mobileRows],
  ['optional sections', (r) => r.designMd?.optional],
  ['labels → observed', (r) => r.measured?.upgraded],
  ['labels → inferred', (r) => r.measured?.downgraded],
  ['colors', (r) => r.brand?.colors],
  ['typography', (r) => r.brand?.typography],
  ['components', (r) => r.brand?.components],
];

function median(values: number[]): number | undefined {
  if (values.length === 0) return undefined;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const fmt = (v: number | undefined) => (v === undefined ? '–' : Number.isInteger(v) ? String(v) : v.toFixed(1));

function summarise(results: SiteResult[]): void {
  const ok = results.filter((r) => r.ok);
  originalLog(`\n${ok.length}/${results.length} sites completed\n`);
  originalLog('| metric | median | mean |');
  originalLog('| --- | ---: | ---: |');
  for (const [name, fn] of METRICS) {
    const vals = ok.map(fn).filter((v): v is number => v !== undefined && !Number.isNaN(v));
    const mean = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : undefined;
    originalLog(`| ${name} | ${fmt(median(vals))} | ${fmt(mean)} |`);
  }
}

function compare(aPath: string, bPath: string): void {
  const a: SiteResult[] = JSON.parse(readFileSync(aPath, 'utf8')).results;
  const b: SiteResult[] = JSON.parse(readFileSync(bPath, 'utf8')).results;
  // Only sites that completed in both runs, so a failure doesn't skew medians.
  const bByUrl = new Map(b.map((r) => [r.url, r]));
  const pairs = a.filter((r) => r.ok && bByUrl.get(r.url)?.ok).map((r) => [r, bByUrl.get(r.url)!] as const);
  originalLog(`\nComparing ${pairs.length} sites that completed in both runs`);
  originalLog(`A = ${aPath}\nB = ${bPath}\n`);
  originalLog('| metric | median A | median B | change |');
  originalLog('| --- | ---: | ---: | ---: |');
  for (const [name, fn] of METRICS) {
    const va = pairs.map(([x]) => fn(x)).filter((v): v is number => v !== undefined);
    const vb = pairs.map(([, y]) => fn(y)).filter((v): v is number => v !== undefined);
    const ma = median(va);
    const mb = median(vb);
    const change = ma !== undefined && mb !== undefined && ma !== 0 ? `${(((mb - ma) / ma) * 100).toFixed(0)}%` : '–';
    originalLog(`| ${name} | ${fmt(ma)} | ${fmt(mb)} | ${change} |`);
  }
  originalLog('\nPer-site Jev score (A → B):');
  for (const [x, y] of pairs) {
    const d = (y.jev?.score ?? 0) - (x.jev?.score ?? 0);
    originalLog(`  ${x.url}: ${x.jev?.score ?? '–'} → ${y.jev?.score ?? '–'}${d ? ` (${d > 0 ? '+' : ''}${d})` : ''}`);
  }
  const failA = a.filter((r) => !r.ok).map((r) => r.url);
  const failB = b.filter((r) => !r.ok).map((r) => r.url);
  if (failA.length || failB.length) {
    originalLog(`\nFailed in A: ${failA.join(', ') || 'none'}\nFailed in B: ${failB.join(', ') || 'none'}`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.compareA) {
    compare(args.compareA, args.compareB);
    return;
  }
  const urls = args.urls ? args.urls.split(',').map((u) => u.trim()).filter(Boolean) : DEFAULT_URLS;
  const concurrency = Math.max(1, Number(args.concurrency ?? 1) || 1);
  const label = args.label ?? new Date().toISOString().replace(/[:.]/g, '-');
  runLabel = label;

  const started = new Date().toISOString();
  const creditsBefore = await firecrawlCredits();
  const results = await runAll(urls, concurrency);
  const creditsAfter = await firecrawlCredits();
  // Team-wide balance: exact only when nothing else spends credits meanwhile.
  const firecrawlCreditsUsed = creditsBefore !== null && creditsAfter !== null ? creditsBefore - creditsAfter : null;
  if (firecrawlCreditsUsed !== null) originalLog(`Firecrawl credits used: ${firecrawlCreditsUsed} (${(firecrawlCreditsUsed / urls.length).toFixed(1)} per site)`);
  mkdirSync(OUT_DIR, { recursive: true });
  const file = path.join(OUT_DIR, `${label}.json`);
  writeFileSync(
    file,
    JSON.stringify(
      {
        label,
        started,
        env: {
          aiProvider: process.env.AI_PROVIDER ?? 'google',
          extractThinking: process.env.GEMINI_EXTRACT_THINKING ?? 'default',
          jev: Boolean(process.env.TYPESAFE_API_KEY),
        },
        firecrawlCreditsUsed,
        results,
      },
      null,
      2,
    ),
  );
  summarise(results);
  originalLog(`\nSaved ${file} (DESIGN.md files in bench-results/designs/${label}/)`);
}

main().then(
  // An SDK keep-alive or poll can hold the event loop open after the results
  // are saved; the benchmark is done at this point.
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
