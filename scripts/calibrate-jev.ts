/**
 * Calibrates the Jev DESIGN.md quality score against published bundles.
 *
 * For each slug it scores the published DESIGN.md and a deliberately degraded
 * copy (generic overview, components stripped of states/use-when, vague
 * rules). A good score separates the two; per-check pass rates show which
 * questions carry signal.
 *
 *   TYPESAFE_API_KEY=… pnpm tsx scripts/calibrate-jev.ts [--n 20] [--out file.json] [slug…]
 *
 * Reads only public pages (uiuxskills.com/library/<slug>/raw). Spend is
 * appended to a ledger file (--ledger) so a budget can be enforced.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createJevClient, jevCostUsd } from '@/lib/quality/jev-client';
import { evaluateDesignMd, type QualityReport } from '@/lib/quality/evaluate-design-md';
import { parseDesignMd, replaceSection } from '@/lib/quality/design-md-parts';

const args = process.argv.slice(2);
const flag = (name: string, dflt: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args.splice(i, 2)[1] : dflt;
};
const n = Number(flag('n', '15'));
const out = flag('out', 'jev-calibration.json');
const ledger = flag('ledger', 'jev-ledger.json');
const budgetUsd = Number(flag('budget', '5'));
const site = flag('site', 'https://uiuxskills.com');

const DEFAULT_SLUGS = [
  'stripe', 'linear', 'notion', 'vercel', 'airtable', 'spotify', 'figma', 'supabase', 'raycast', 'resend',
  'nike', 'tesla', 'uber', 'shopify', 'webflow', 'intercom', 'posthog', 'mistral-ai', 'coinbase', 'wise',
  'starbucks', 'ibm', 'sentry', 'zapier', 'miro', 'framer', 'revolut', 'cursor', 'mintlify', 'clickhouse',
];

function spent(): number {
  if (!existsSync(ledger)) return 0;
  return (JSON.parse(readFileSync(ledger, 'utf8')) as { usd: number }).usd;
}
function addSpend(tokens: number) {
  const prev = existsSync(ledger) ? (JSON.parse(readFileSync(ledger, 'utf8')) as { usd: number; tokens: number }) : { usd: 0, tokens: 0 };
  writeFileSync(ledger, JSON.stringify({ usd: prev.usd + jevCostUsd(tokens), tokens: prev.tokens + tokens }, null, 2));
}

export function stripRawHeader(raw: string): string {
  const i = raw.indexOf('\n---\n\n---\n');
  return i >= 0 ? raw.slice(i + 6) : raw;
}

/** A plausibly-shaped but low-quality copy of a DESIGN.md. */
export function degrade(md: string): string {
  let doc = md;
  const parts = () => parseDesignMd(doc);
  const swap = (key: string, text: string) => {
    const s = parts().sections.find((x) => x.key === key);
    if (s) doc = replaceSection(doc, s, text);
  };
  swap('overview', '## Overview\n\nA clean and modern website with a nice design that looks great on every device.');
  const comps = parts().components;
  swap(
    'components',
    `## Components\n\n${comps.map((c) => `### ${c.name}\nA ${c.name.toLowerCase()} component that fits the overall style.`).join('\n\n')}`,
  );
  swap(
    'dosDonts',
    "## Do's and Don'ts\n\n| Do | Don't |\n| --- | --- |\n| Keep things clean | Don't make it messy |\n| Be consistent | Avoid inconsistency |\n| Use good spacing | Don't crowd things |\n| Make it look nice | Don't make it ugly |\n| Follow the brand | Don't ignore the brand |\n| Use colours well | Avoid bad colours |\n| Keep text readable | Don't use hard-to-read text |\n| Think about users | Don't forget users |",
  );
  swap('layout', '## Layout\n\nThe layout is well organised and easy to navigate.');
  return doc;
}

async function main() {
  const apiKey = process.env.TYPESAFE_API_KEY;
  if (!apiKey) throw new Error('Set TYPESAFE_API_KEY');
  const client = createJevClient({ apiKey });
  const slugs = (args.length ? args : DEFAULT_SLUGS).slice(0, n);
  const rows: Array<{ slug: string; good: QualityReport; bad: QualityReport }> = [];

  for (const slug of slugs) {
    if (spent() >= budgetUsd) {
      console.log(`budget reached (${spent().toFixed(4)} USD); stopping`);
      break;
    }
    const res = await fetch(`${site}/library/${slug}/raw`);
    if (!res.ok) {
      console.log(`${slug}: HTTP ${res.status}, skipped`);
      continue;
    }
    const md = stripRawHeader(await res.text());
    const [good, bad] = await Promise.all([evaluateDesignMd(md, client), evaluateDesignMd(degrade(md), client)]);
    addSpend(good.inputTokens + bad.inputTokens);
    rows.push({ slug, good, bad });
    const secs = good.sections.map((s) => `${s.key}=${Math.round(s.quality * 100)}`).join(' ');
    console.log(`${slug.padEnd(14)} good=${good.score} bad=${bad.score}  ${secs}  tokens=${good.inputTokens + bad.inputTokens}`);
  }

  // Per-check pass rates on good vs degraded docs (section:id keys).
  const rate: Record<string, { good: number[]; bad: number[] }> = {};
  for (const r of rows) {
    for (const [kind, rep] of [['good', r.good], ['bad', r.bad]] as const) {
      for (const s of rep.sections) {
        for (const c of s.checks) {
          const key = `${s.key}:${c.id.replace(/^row_\d+/, 'row').replace(/^[a-z0-9_]+?_(anatomy|states|use_when)$/, 'comp_$1').replace(/^(role|level|use)_.*/, '$1_*')}`;
          (rate[key] ??= { good: [], bad: [] })[kind].push(c.noul);
        }
      }
    }
  }
  const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
  console.log('\ncheck                              mean(good)  mean(bad)  n');
  for (const [k, v] of Object.entries(rate).sort()) {
    console.log(`${k.padEnd(34)} ${mean(v.good).toFixed(2).padStart(9)}  ${mean(v.bad).toFixed(2).padStart(9)}  ${v.good.length}`);
  }
  const goods = rows.map((r) => r.good.score);
  const bads = rows.map((r) => r.bad.score);
  console.log(`\nscore good: mean ${mean(goods).toFixed(1)} min ${Math.min(...goods)} max ${Math.max(...goods)}`);
  console.log(`score bad:  mean ${mean(bads).toFixed(1)} min ${Math.min(...bads)} max ${Math.max(...bads)}`);
  console.log(`pairs where good > bad: ${rows.filter((r) => r.good.score > r.bad.score).length}/${rows.length}`);
  console.log(`total spend so far: ${spent().toFixed(4)} USD`);
  writeFileSync(out, JSON.stringify(rows, null, 2));
}

if (process.argv[1]?.endsWith('calibrate-jev.ts')) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
