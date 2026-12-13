/**
 * Calibrates Gate 0 (is the screenshot the real page?) on labelled images.
 * Every image in the given folders counts as the real page unless its file
 * name starts with "notready-" or is listed in --not-ready. Prints Jev's
 * answers per image and the misses at several probability bars.
 *
 *   TYPESAFE_API_KEY=… pnpm tsx scripts/calibrate-jev-screenshot.ts [--not-ready a,b] dir…
 *
 * Behind an HTTPS proxy add NODE_USE_ENV_PROXY=1.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createJevClient, jevCostUsd } from '@/lib/quality/jev-client';
import { prepareScreenshot } from '@/lib/quality/verify-tokens';
import { checkScreenshot, decideScreenshot } from '@/lib/quality/screenshot-ready';

const args = process.argv.slice(2);
const ni = args.indexOf('--not-ready');
const notReady = new Set(ni >= 0 ? args.splice(ni, 2)[1].split(',') : []);

async function main() {
  const client = createJevClient({ apiKey: process.env.TYPESAFE_API_KEY ?? 'unset' });
  const files = args.flatMap((d) =>
    readdirSync(d)
      .filter((f) => /\.(png|jpe?g|webp)$/i.test(f))
      .map((f) => join(d, f)),
  );
  const rows: Array<{ name: string; bad: boolean; answers: Record<string, unknown> }> = [];
  let tokens = 0;
  await Promise.all(
    files.map(async (file) => {
      const name = basename(file).replace(/\.\w+$/, '');
      const bad = name.startsWith('notready-') || notReady.has(name);
      const jpeg = await prepareScreenshot(readFileSync(file));
      const r = await checkScreenshot({ client, screenshotJpeg: jpeg });
      tokens += r.inputTokens;
      rows.push({ name, bad, answers: r.answers });
      const a = r.answers.screen as { choice: string; probabilities: Record<string, number> };
      const b = r.answers.screen_rev as { choice: string; probabilities: Record<string, number> };
      console.log(
        `${bad ? 'BAD ' : 'good'} ${name.padEnd(28)} ${r.ready ? 'ready' : 'NOT  '} ${String(r.kind).padEnd(8)} page=${(a.probabilities.page ?? 0).toFixed(2)}/${(b.probabilities.page ?? 0).toFixed(2)}  [${a.choice} ${a.probabilities[a.choice]?.toFixed(2)} / ${b.choice} ${b.probabilities[b.choice]?.toFixed(2)}]`,
      );
    }),
  );
  for (const bar of [0.3, 0.4, 0.45, 0.5, 0.55]) {
    const fp = rows.filter((r) => !r.bad && !decideScreenshot(r.answers, bar).ready).map((r) => r.name);
    const fn = rows.filter((r) => r.bad && decideScreenshot(r.answers, bar).ready).map((r) => r.name);
    console.log(`bar ${bar}: good flagged ${fp.length} [${fp.join(', ')}]; bad missed ${fn.length} [${fn.join(', ')}]`);
  }
  console.log(`${rows.length} images, ${tokens} input tokens, $${jevCostUsd(tokens).toFixed(4)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
