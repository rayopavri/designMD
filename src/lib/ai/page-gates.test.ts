/**
 * Runs FIND_GATE_SCRIPT in Chromium on small pages: which gate it finds, what
 * it would click and fill, and that it leaves ordinary pages alone. Skipped
 * without a browser unless REQUIRE_BROWSER_TESTS=1, like measure-page-copy.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { FIND_GATE_SCRIPT, HIDE_STUCK_LOADER_SCRIPT, parseGate } from './page-gates';

type Page = {
  setContent: (html: string) => Promise<void>;
  evaluate: <T>(script: string) => Promise<T>;
};
type Browser = { newPage: (o: object) => Promise<Page>; close: () => Promise<void> };

function loadChromium(): { launch: () => Promise<Browser> } | null {
  try {
    return createRequire(__filename)('playwright').chromium;
  } catch {
    return null;
  }
}

const chromium = loadChromium();
const required = process.env.REQUIRE_BROWSER_TESTS === '1';

const COPY = '<main><h1>Our whiskey</h1>' + '<p>Distilled slowly in small batches since 1780, for people who like it neat.</p>'.repeat(60) + '</main>';
const overlay = (inner: string, attrs = '') =>
  `<div ${attrs} style="position:fixed;inset:0;background:#222;color:#fff;z-index:99">${inner}</div>`;

interface Case {
  name: string;
  html: string;
  /** Null: nothing is in the way. */
  gate: { kind: string; label?: string; click?: boolean } | null;
  fills?: string[];
  selects?: string[];
  checks?: number;
}

const CASES: Case[] = [
  { name: 'yes/no age check', html: COPY + overlay('<p>Are you the legal drinking age where you live?</p><button>NO</button><button>YES</button>'), gate: { kind: 'age', label: 'YES' } },
  {
    name: 'birth date in three boxes, before the cookie banner',
    html:
      COPY +
      overlay('<p>You have to be over 21 to enter this site. Please enter your date of birth.</p><input placeholder="MM"><input placeholder="DD"><input placeholder="YYYY"><button>OK</button><label><input type="checkbox">Remember me</label><a href="#">Terms</a>'),
    gate: { kind: 'age', label: 'OK' },
    fills: ['06', '06', '1985'],
    checks: 0,
  },
  {
    name: 'birth year on its own page with a long country list',
    html: `<h1>ID please</h1><input placeholder="YYYY"><select>${Array.from({ length: 200 }, (_, i) => `<option value="${i}">Country number ${i}</option>`).join('')}</select><button>ENTER</button>`,
    gate: { kind: 'age', label: 'ENTER' },
    fills: ['1985'],
  },
  {
    name: 'one digit per box, no button',
    html: overlay('<p>What is your year of birth?</p>' + '<input maxlength="1">'.repeat(4)),
    gate: { kind: 'age', label: '', click: false },
    fills: ['1', '9', '8', '5'],
  },
  {
    name: 'birth date dropdowns and a confirmation box, without the newsletter one',
    html: overlay('<p>Verify your age</p><select name="month"><option value="">Month</option><option value="5">May</option><option value="6">June</option></select><select name="day"><option value="">Day</option><option value="6">6</option><option value="16">16</option></select><select name="year"><option value="">Year</option><option>1985</option></select><label><input type="checkbox">I agree to the terms</label><label><input type="checkbox">Send me newsletter offers</label><button>Submit</button>'),
    gate: { kind: 'age', label: 'Submit' },
    selects: ['6', '6', '1985'],
    checks: 1,
  },
  { name: 'Spanish age check', html: COPY + overlay('<p>¿Eres mayor de edad?</p><button>No</button><button>Sí</button>'), gate: { kind: 'age', label: 'Sí' } },
  {
    name: 'cookie banner: refuses rather than accepts',
    html: COPY + '<div style="position:fixed;bottom:0;left:0;right:0;height:120px;background:#fff">We use cookies.<button>Accept all</button><button>Reject all</button></div>',
    gate: { kind: 'consent', label: 'Reject all' },
  },
  { name: 'country picker', html: COPY + overlay('<h2>Choose your country or region</h2><a href="#">France</a><a href="#">Global (English)</a><a href="#">United States</a>'), gate: { kind: 'country', label: 'United States' } },
  { name: 'country picker without the US', html: COPY + overlay('<h2>Choose your country or region</h2><a href="#">France</a><a href="#">Global (English)</a>'), gate: { kind: 'country', label: 'Global English' } },
  { name: 'enter screen, quiet option first', html: COPY + overlay('<button>Enter with sound</button><button>Enter without sound</button>'), gate: { kind: 'enter', label: 'Enter without sound' } },
  { name: 'button text doubled for a hover effect', html: COPY + overlay('<button><span>Enter without audio</span> <span>Enter without audio</span></button>'), gate: { kind: 'enter', label: 'Enter without audio' } },
  { name: 'enter made from a plain element', html: '<div style="height:100vh"><span style="cursor:pointer">[ Click to enter ]</span></div>', gate: { kind: 'enter', label: 'Click to enter' } },
  {
    name: 'newsletter popup: closes it and leaves the form alone',
    html: COPY + '<div role="dialog" style="position:fixed;top:200px;left:400px;width:600px;height:400px;background:#fff">Get 10% off<input type="email"><button>Sign up</button><button aria-label="Close dialog"><svg width="20" height="20"></svg></button></div>',
    gate: { kind: 'popup', label: 'Close dialog' },
    fills: [],
  },
  { name: 'ordinary page', html: '<header style="position:fixed;top:0;left:0;right:0;height:80px"><nav><a href="#">Shop</a><button>Continue</button><button>Start</button></nav></header><div style="height:100px"></div>' + COPY, gate: null },
  { name: 'ordinary page that mentions the drinking age in its footer', html: `<div style="height:300px"><button>Explore</button></div>${COPY}<footer>Please drink responsibly. Legal drinking age only. <a href="#">Enter</a></footer>`, gate: null },
  { name: 'whole site in one fixed scroller', html: `<div style="position:fixed;inset:0;overflow:auto"><button>Start</button>${COPY}</div>`, gate: null },
  { name: 'gate that is already hidden', html: overlay('<p>Are you over 18?</p><button>Yes</button>').replace('position:fixed', 'opacity:0;pointer-events:none;position:fixed') + COPY, gate: null },
  { name: 'loader with nothing to click', html: COPY + overlay('<p>69%</p>', 'class="loader"'), gate: null },
];

test('finds what stands in front of a page', { skip: chromium || required ? false : 'playwright is not installed' }, async (t) => {
  assert.ok(chromium, 'REQUIRE_BROWSER_TESTS=1 but playwright could not be loaded');
  let browser: Browser;
  try {
    browser = await chromium.launch();
  } catch (err) {
    const reason = `chromium could not launch: ${(err as Error).message.split('\n')[0]}`;
    if (required) throw new Error(`REQUIRE_BROWSER_TESTS=1 but ${reason}`);
    t.skip(reason);
    return;
  }
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const marks = (attr: string) =>
      page.evaluate<string[]>(`[...document.querySelectorAll('[${attr}]')].map((e) => e.getAttribute('${attr}'))`);
    for (const c of CASES) {
      await t.test(c.name, async () => {
        await page.setContent(c.html);
        const gate = parseGate(await page.evaluate(FIND_GATE_SCRIPT));
        if (!c.gate) return assert.equal(gate, null);
        assert.ok(gate, 'no gate found');
        assert.equal(gate.kind, c.gate.kind);
        if (c.gate.label !== undefined) assert.equal(gate.label, c.gate.label);
        assert.equal(gate.click, c.gate.click ?? true);
        if (c.fills) assert.deepEqual(await marks('data-uiux-fill'), c.fills);
        if (c.selects) assert.deepEqual(await marks('data-uiux-select'), c.selects);
        if (c.checks !== undefined) assert.equal((await marks('data-uiux-check')).length, c.checks);
      });
    }
    await t.test('hides a stuck loader only when a page is behind it', async () => {
      const loader = overlay('<p>69%</p>', 'class="b-loader"');
      await page.setContent(COPY + loader);
      assert.equal(await page.evaluate(HIDE_STUCK_LOADER_SCRIPT), true);
      await page.setContent(loader);
      assert.equal(await page.evaluate(HIDE_STUCK_LOADER_SCRIPT), false);
      await page.setContent(`<div class="loader-done">${COPY}</div>`);
      assert.equal(await page.evaluate(HIDE_STUCK_LOADER_SCRIPT), false);
    });
  } finally {
    await browser.close();
  }
});

test('reads only well-formed answers', () => {
  assert.equal(parseGate(''), null);
  assert.equal(parseGate('nope'), null);
  assert.equal(parseGate('{"kind":"other"}'), null);
  assert.deepEqual(parseGate('{"kind":"age","label":"Yes","click":true}'), { kind: 'age', label: 'Yes', click: true });
});
