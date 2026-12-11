/**
 * Manual end-to-end check of one rewrite round on a published bundle.
 *
 *   plan  <slug> <dir>          → scores it, writes <dir>/<slug>.prompt.txt (system + user prompt)
 *   apply <slug> <dir> <output> → applies the model output, re-scores, prints before/after
 *
 * The rewrite itself is run by hand with any model (production uses Gemini).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createJevClient } from '@/lib/quality/jev-client';
import { evaluateDesignMd } from '@/lib/quality/evaluate-design-md';
import { applyRepair, buildRepairPrompt, parseRepairOutput, planRepair, REPAIR_SYSTEM_PROMPT } from '@/lib/quality/repair-design-md';

const [mode, slug, dir, outputFile] = process.argv.slice(2);
const client = createJevClient({ apiKey: process.env.TYPESAFE_API_KEY ?? '' });

async function load(): Promise<string> {
  const raw = await (await fetch(`https://uiuxskills.com/library/${slug}/raw`)).text();
  return raw.slice(raw.indexOf('\n---\n\n---\n') + 6);
}

function summary(r: Awaited<ReturnType<typeof evaluateDesignMd>>) {
  return `${r.score}  ${r.sections.map((s) => `${s.key}=${Math.round(s.quality * 100)}`).join(' ')}`;
}

async function main() {
  const md = await load();
  const report = await evaluateDesignMd(md, client);
  const plan = planRepair(md, report);
  if (mode === 'plan') {
    writeFileSync(join(dir, `${slug}.md`), md);
    const prompt = `${REPAIR_SYSTEM_PROMPT}\n\n=====\n\n${buildRepairPrompt(md, plan, { name: slug })}`;
    writeFileSync(join(dir, `${slug}.prompt.txt`), prompt);
    console.log(`before: ${summary(report)}`);
    console.log(`sections to rewrite: ${plan.sections.map((s) => `${s.key} (${s.fixes.length} fixes)`).join(', ')}`);
    return;
  }
  const next = applyRepair(md, plan, parseRepairOutput(readFileSync(outputFile, 'utf8')));
  writeFileSync(join(dir, `${slug}.refined.md`), next);
  const after = await evaluateDesignMd(next, client);
  console.log(`before: ${summary(report)}`);
  console.log(`after:  ${summary(after)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
