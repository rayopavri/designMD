/**
 * Runs the live browser capture (src/lib/ai/live-capture.ts) on real sites and
 * saves the frames, so a gate or loader it can't pass is easy to see.
 *
 *   FIRECRAWL_API_KEY=… pnpm tsx scripts/check-live-capture.ts <out-dir> <url>…
 *
 * About 2 Firecrawl credits a site. Behind an HTTPS proxy add NODE_USE_ENV_PROXY=1.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Firecrawl from '@mendable/firecrawl-js';
import { liveCapture } from '@/lib/ai/live-capture';

async function main() {
  const [dir, ...urls] = process.argv.slice(2);
  if (!dir || urls.length === 0) throw new Error('usage: check-live-capture.ts <out-dir> <url>…');
  mkdirSync(dir, { recursive: true });
  const client = new Firecrawl({ apiKey: process.env.FIRECRAWL_API_KEY ?? '' });
  const queue = [...urls];
  const worker = async () => {
    for (let url = queue.shift(); url; url = queue.shift()) {
      const t0 = Date.now();
      const name = new URL(url).hostname.replace(/^www\./, '');
      try {
        const c = await liveCapture(client, url);
        c.frames.forEach((f, i) => writeFileSync(join(dir, `${name}-${i + 1}.jpg`), f));
        console.log(
          `ok   ${name} ${Math.round((Date.now() - t0) / 1000)}s frames=${c.frames.length} gates=[${c.gates.map((g) => `${g.kind}:${g.label}`).join(' | ')}] measured=${Boolean(c.measured)} html=${c.html?.length ?? 0} text=${c.text.length}`,
        );
      } catch (err) {
        console.log(`FAIL ${name} ${Math.round((Date.now() - t0) / 1000)}s ${err instanceof Error ? err.message : err}`);
      }
    }
  };
  // The Firecrawl plan allows 5 jobs at once; leave room for production.
  await Promise.all(Array.from({ length: 4 }, worker));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
