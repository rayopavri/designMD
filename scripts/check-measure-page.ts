/**
 * Runs the in-browser measurement (src/lib/generator/measure-page.ts) on a
 * real page in a local Chromium and prints the facts the models would get.
 * Use it to check the measurement on a site before or after changing the
 * script, without spending Firecrawl or Gemini credits.
 *
 * Usage:
 *   pnpm tsx scripts/check-measure-page.ts https://linear.app
 *   pnpm tsx scripts/check-measure-page.ts ./page.html --raw    # also print the raw measurement
 *
 * Needs Playwright with Chromium (`npx playwright install chromium`); it is
 * not a project dependency. Unlike production it skips the cookie-banner
 * dismissal, so a consent overlay can affect the numbers.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { MEASURE_PAGE_SCRIPT, parseMeasurement } from '../src/lib/generator/measure-page';
import { analyzeMeasurement, factsForAuthor, factsForExtraction } from '../src/lib/generator/measure-analysis';

type Browser = { newPage(o: object): Promise<Page>; close(): Promise<void> };
type Page = {
  goto(url: string, o: object): Promise<unknown>;
  setContent(html: string): Promise<void>;
  waitForTimeout(ms: number): Promise<void>;
  evaluate(script: string): Promise<unknown>;
};

async function main() {
  const target = process.argv[2];
  const raw = process.argv.includes('--raw');
  if (!target) {
    console.error('Usage: pnpm tsx scripts/check-measure-page.ts <url | file.html> [--raw]');
    process.exit(1);
  }
  let chromium: { launch(): Promise<Browser> };
  try {
    chromium = createRequire(import.meta.url)('playwright').chromium;
  } catch {
    console.error('Playwright is not installed. Run: npm i -g playwright && npx playwright install chromium');
    process.exit(1);
  }
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    if (/^https?:\/\//.test(target)) {
      await page.goto(target, { waitUntil: 'load', timeout: 45_000 });
      // Same settle time as the production capture (waitFor + PREP_ACTIONS).
      await page.waitForTimeout(3_600);
    } else {
      await page.setContent(readFileSync(path.resolve(target), 'utf8'));
    }
    const value = await page.evaluate(MEASURE_PAGE_SCRIPT);
    const measurement = parseMeasurement([{ type: typeof value, value }]);
    if (!measurement) {
      console.error('The script returned nothing usable:', String(value).slice(0, 300));
      process.exit(1);
    }
    const facts = analyzeMeasurement(measurement);
    if (raw) console.log('RAW MEASUREMENT\n', JSON.stringify(measurement, null, 2));
    console.log(`measured in ${measurement.ms}ms, ${JSON.stringify(measurement).length} chars, errors: ${JSON.stringify(measurement.errors)}`);
    console.log('\nEXTRACTION FACTS\n', JSON.stringify(factsForExtraction(facts), null, 2));
    console.log('\nAUTHOR FACTS\n', JSON.stringify(factsForAuthor(facts), null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
