/**
 * Runs the real MEASURE_PAGE_SCRIPT in Chromium on a page whose CSS lists a
 * cookie banner's and a chat widget's state rules first, and checks that the
 * recorded component states come from the brand's own buttons, inputs and
 * links, not from overlays, parent hovers or rules that match nothing.
 *
 * Same browser requirements as measure-page-copy.test.ts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { MEASURE_PAGE_SCRIPT, type PageMeasurement } from './measure-page';
import { selectStates } from './measure-analysis';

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
  'state rules come from visible brand components, not overlays',
  { skip: chromium || browserRequired ? false : 'playwright is not installed' },
  async (t) => {
    assert.ok(chromium, 'REQUIRE_BROWSER_TESTS=1 but playwright could not be loaded');
    let browser: Browser;
    try {
      browser = await chromium.launch();
    } catch (err) {
      const reason = `chromium could not launch: ${(err as Error).message.split('\n')[0]}`;
      if (browserRequired) throw new Error(`REQUIRE_BROWSER_TESTS=1 but ${reason}`);
      t.skip(reason);
      return;
    }
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      await page.setContent(readFileSync(path.join(__dirname, '__fixtures__', 'measure-states.html'), 'utf8'));
      const raw = await page.evaluate(MEASURE_PAGE_SCRIPT);
      const m = (typeof raw === 'string' ? JSON.parse(raw) : raw) as PageMeasurement;
      const states = m.css?.states ?? [];
      const sels = states.map((s) => s.sel);

      // Overlay, parent-hover and unmatched rules are dropped.
      assert.ok(!sels.some((s) => /CookieSettings|chat-launcher|unused-widget|feature/.test(s)), `unexpected: ${sels.join(' | ')}`);
      // The brand's own states are kept, each tied to the component it matched.
      const find = (sel: string, state: string) => states.find((s) => s.sel === sel && s.state === state);
      assert.equal(find('.btn-primary:hover', 'hover')?.comp, 'button');
      assert.equal(find('.btn-primary:hover', 'hover')?.n, 2);
      assert.equal(find('.btn-primary:focus-visible', 'focus-visible')?.comp, 'button');
      assert.equal(find('.btn-primary:disabled', 'disabled')?.decl.cursor, 'not-allowed');
      assert.equal(find('input.field:focus', 'focus')?.comp, 'input');
      assert.equal(find('input.field:focus', 'focus')?.decl['border-width'], '2px');
      assert.equal(find('.nav-link:hover', 'hover')?.comp, 'link');
      // Buttons come before inputs and links.
      assert.equal(states[0].comp, 'button');
      assert.ok((m.css?.stateRules?.found ?? 0) > (m.css?.stateRules?.matched ?? 0));

      // Consent-banner buttons are not measured as brand buttons either.
      assert.ok(!(m.components?.buttons ?? []).some((b) => b.sample === 'Accept all' || b.sample === 'Settings'));

      // The analysis keeps the component on each state.
      const picked = selectStates(states);
      assert.ok(picked.length > 0 && picked.every((s) => s.component));
    } finally {
      await browser.close();
    }
  },
);
