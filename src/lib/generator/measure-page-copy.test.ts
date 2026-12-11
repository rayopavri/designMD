/**
 * Runs the real MEASURE_PAGE_SCRIPT in Chromium on a fixture page and checks
 * which copy it collects: CTAs, headings and paragraphs, minus navigation,
 * dropdown triggers and decorative UI the site hides from users.
 *
 * Needs Playwright (a dev dependency) and a Chromium build
 * (`pnpm exec playwright install chromium`). Without a browser the test is
 * skipped with the reason, except when REQUIRE_BROWSER_TESTS=1 (set in CI):
 * then a missing browser fails the run instead of silently skipping it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { MEASURE_PAGE_SCRIPT, type PageMeasurement } from './measure-page';

type Browser = { newPage: (o: object) => Promise<Page>; close: () => Promise<void> };
type Page = { setContent: (html: string) => Promise<void>; evaluate: (script: string) => Promise<unknown> };

function loadChromium(): { launch: () => Promise<Browser> } | null {
  try {
    return createRequire(__filename)('playwright').chromium;
  } catch {
    return null;
  }
}

const chromium = loadChromium();
const browserRequired = process.env.REQUIRE_BROWSER_TESTS === '1';

test(
  'measurement collects only user-facing brand copy',
  { skip: chromium || browserRequired ? false : 'playwright is not installed' },
  async (t) => {
    assert.ok(chromium, 'REQUIRE_BROWSER_TESTS=1 but playwright could not be loaded');
    let browser: Browser;
    try {
      browser = await chromium.launch();
    } catch (err) {
      const reason = `chromium could not launch: ${(err as Error).message.split('\n')[0]}`;
      if (browserRequired) throw new Error(`REQUIRE_BROWSER_TESTS=1 but ${reason}`);
      // Playwright without a browser build is the same situation as no Playwright.
      t.skip(reason);
      return;
    }
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      await page.setContent(readFileSync(path.join(__dirname, '__fixtures__', 'measure-copy.html'), 'utf8'));
      const raw = await page.evaluate(MEASURE_PAGE_SCRIPT);
      const m = (typeof raw === 'string' ? JSON.parse(raw) : raw) as PageMeasurement;

      // Real CTAs, including links styled as buttons with hashed classes (a
      // solid one, and a ghost one with a faint fill and inset ring).
      // Not: nav and dropdown triggers, plain or highlighted text links, a
      // padded link with no fill/border/shadow or only a transparent
      // utility-CSS ring (box-shadow: 0 0 #0000), tabindex="-1"
      // buttons, or anything inside the decorative mockup / inert panel.
      assert.deepEqual(m.copy?.ctas, ['Get started', 'Start building', 'Request a demo', 'Contact sales', 'Accept all cookies']);
      // aria-hidden on the app root (modal open) does not hide the page copy,
      // but the mockup's own heading and paragraph are left out.
      assert.deepEqual(m.copy?.headings, [{ level: 1, text: 'Plan and build products' }]);
      assert.deepEqual(m.copy?.paragraphs, ['Teams plan, build and ship software with focus and speed every single day.']);
      assert.deepEqual(m.copy?.nav, ['Pricing']);

      // No modal open: a hidden body-level panel (an off-canvas menu) is a
      // dormant region, so its copy is left out.
      await page.evaluate(`(() => {
        document.querySelector('[role="dialog"]').remove();
        document.getElementById('app').removeAttribute('aria-hidden');
        const panel = document.createElement('aside');
        panel.setAttribute('aria-hidden', 'true');
        panel.innerHTML = '<h2>Off-canvas menu</h2><p>Dormant panel copy that a visitor does not see on load at all.</p><button>Panel action</button><nav><a href="/signup">Get started</a></nav>';
        document.body.appendChild(panel);
      })()`);
      const raw2 = await page.evaluate(MEASURE_PAGE_SCRIPT);
      const m2 = (typeof raw2 === 'string' ? JSON.parse(raw2) : raw2) as PageMeasurement;
      assert.deepEqual(m2.copy?.ctas, ['Get started', 'Start building', 'Request a demo', 'Contact sales']);
      assert.deepEqual(m2.copy?.headings, [{ level: 1, text: 'Plan and build products' }]);
      assert.deepEqual(m2.copy?.paragraphs, ['Teams plan, build and ship software with focus and speed every single day.']);
      // The hidden menu's "Get started" link is not nav, so analyzeCopy won't
      // drop the visible "Get started" CTA as a nav duplicate.
      assert.deepEqual(m2.copy?.nav, ['Pricing']);
    } finally {
      await browser.close();
    }
  },
);
