/**
 * Live browser capture: one Firecrawl Interact session (a real Playwright
 * page) that loads the site, gets past whatever stands in front of the page
 * (page-gates.ts), takes a few frames and measures the page.
 *
 * Why not another scrape: some loaders never finish in Firecrawl's scrape
 * browser however long we wait. 2025.unseen.co stays at "69%" after 50s
 * there, because its loader waits for ten autoplay videos to report ready,
 * and opens within seconds in an Interact session. Scrape actions also can't
 * react to what is on the page, so they can't answer an age check.
 *
 * Billed by session time (2 credits a minute, one-minute minimum), so the
 * session is always deleted. One call may print at most 1 MiB, so each frame
 * is its own call.
 */
import type Firecrawl from '@mendable/firecrawl-js';

import { parseMeasurement, MEASURE_PAGE_SCRIPT, type PageMeasurement } from '@/lib/generator/measure-page';
import { FIND_GATE_SCRIPT, HIDE_STUCK_LOADER_SCRIPT, parseGate, type Gate, type GateKind } from './page-gates';

/** The three SDK calls used, so tests can pass a fake. */
export type LiveBrowserClient = Pick<Firecrawl, 'browser' | 'browserExecute' | 'deleteBrowser'>;

export interface LiveCapture {
  /** JPEG frames in time order. */
  frames: Buffer[];
  measured: PageMeasurement | null;
  html: string | null;
  /** Visible page text, for sites whose first scrape only read a gate. */
  text: string;
  finalUrl: string | null;
  /** Gates that were answered, in order. */
  gates: Gate[];
}

/** Pause before each frame, after any gates are cleared. */
export const LIVE_FRAME_PAUSES_MS = [2_500, 3_500, 4_500] as const;
/** No new frame starts after this, so the session ends inside the budget. */
const FRAMES_UNTIL_MS = 40_000;
/** Longest a capture takes without an extra wait, session clean-up included. */
export const LIVE_CAPTURE_MAX_MS = 92_000;
const MAX_GATES = 6;
const OPEN_ATTEMPTS = 4;
const OPEN_RETRY_MS = 3_000;
/** Characters of output per call, under Firecrawl's 1 MiB cap. */
const MAX_OUTPUT = 1_000_000;
const MAX_TEXT = 20_000;

/** Answers up to `max` gates with real input events. Shared by every call. */
const helpers = (max: number) => `
const gates = [];
const host = (u) => { try { return new URL(u).hostname.split('.').slice(-2).join('.'); } catch { return ''; } };
// The page itself, then any frame covering much of it: some age checks are
// served in one (greygoose.com).
const findGate = async () => {
  for (const at of page.frames()) {
    if (at !== page.mainFrame()) {
      const el = await at.frameElement().catch(() => null);
      const box = el && (await el.isVisible().catch(() => false)) ? await el.boundingBox().catch(() => null) : null;
      if (!box || box.width * box.height < 250000 || box.y > 450) continue;
    }
    const raw = await at.evaluate(${JSON.stringify(FIND_GATE_SCRIPT)}).catch(() => '');
    if (raw) return { raw, at };
  }
  return { raw: '', at: page };
};
const clearGates = async () => {
  let last = '';
  for (let i = 0; i < ${max}; i++) {
    const { raw, at } = await findGate();
    if (!raw || raw === last) return;
    last = raw;
    const before = page.url();
    for (const el of await at.locator('[data-uiux-fill]').all()) {
      const value = await el.getAttribute('data-uiux-fill').catch(() => null);
      const type = await el.getAttribute('type').catch(() => null);
      if (!value) continue;
      if (type === 'date' || type === 'month') { await el.fill(value, { timeout: 2000 }).catch(() => {}); continue; }
      await el.click({ timeout: 2000 }).catch(() => {});
      await el.fill('', { timeout: 1000 }).catch(() => {});
      await el.pressSequentially(value, { delay: 30, timeout: 3000 }).catch(() => {});
    }
    for (const el of await at.locator('[data-uiux-select]').all()) {
      const value = await el.getAttribute('data-uiux-select').catch(() => null);
      if (value !== null) await el.selectOption(value, { timeout: 2000 }).catch(() => {});
    }
    for (const el of await at.locator('[data-uiux-check]').all()) await el.check({ timeout: 2000, force: true }).catch(() => {});
    if (JSON.parse(raw).click) await at.locator('[data-uiux-gate]').first().click({ timeout: 3000 }).catch(() => {});
    else await page.keyboard.press('Enter').catch(() => {});
    gates.push(raw);
    await page.waitForTimeout(1500);
    await page.waitForLoadState('load', { timeout: 8000 }).catch(() => {});
    // A click that left the site is undone, and nothing more is clicked.
    if (host(page.url()) !== host(before)) { await page.goto(before, { waitUntil: 'load', timeout: 12000 }).catch(() => {}); return; }
  }
};`;

/** A string as a JavaScript literal, with characters that could end a script or a line escaped. */
const jsString = (value: string) =>
  JSON.stringify(value).replace(/[<>\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

const wrap = (body: string) => `await (async () => {${body}\n})();`;

export function openCode(url: string, extraWaitMs: number): string {
  return wrap(`
await page.setViewportSize({ width: 1440, height: 900 });
let failed = '';
await page.goto(${jsString(url)}, { waitUntil: 'load', timeout: 25000 }).catch((e) => { failed = String(e).slice(0, 200); });
await page.waitForTimeout(${2_000 + Math.max(0, Math.floor(extraWaitMs))});
console.log(JSON.stringify({ url: page.url(), failed }));`);
}

export function frameCode(pauseMs: number, maxGates: number, last = false): string {
  return wrap(`${helpers(maxGates)}
await clearGates();
await page.waitForTimeout(${Math.floor(pauseMs)});${last ? `
if (await page.evaluate(${JSON.stringify(HIDE_STUCK_LOADER_SCRIPT)}).catch(() => false)) await page.waitForTimeout(1000);` : ''}
let jpeg = '';
// Playwright waits for a steady frame, which heavy WebGL pages may never give
// it; the browser's own capture takes whatever is on screen.
const shoot = async (quality) => {
  const b = await page.screenshot({ type: 'jpeg', quality, timeout: 7000 }).catch(() => null);
  if (b) return b.toString('base64');
  const cdp = await page.context().newCDPSession(page);
  const raw = cdp.send('Page.captureScreenshot', { format: 'jpeg', quality, clip: { x: 0, y: 0, width: 1440, height: 900, scale: 1 } }).catch(() => null);
  const shot = await Promise.race([raw, new Promise((r) => setTimeout(() => r(null), 10000))]);
  return shot ? shot.data : '';
};
for (const quality of [80, 50, 25]) {
  jpeg = await shoot(quality).catch(() => '');
  if (!jpeg) break;
  if (jpeg.length < ${MAX_OUTPUT - 10_000}) break;
  jpeg = '';
}
console.log(JSON.stringify({ gates, jpeg }));`);
}

export function readCode(): string {
  return wrap(`
const measured = await page.evaluate(${JSON.stringify(MEASURE_PAGE_SCRIPT)}).catch(() => null);
const text = await page.evaluate(() => document.body.innerText).catch(() => '');
let html = await page.content().catch(() => null);
const out = { url: page.url(), measured, text: String(text).slice(0, ${MAX_TEXT}) };
const room = ${MAX_OUTPUT} - Buffer.byteLength(JSON.stringify(out));
if (!html || Buffer.byteLength(JSON.stringify(html)) > room - 100) html = null;
console.log(JSON.stringify({ ...out, html }));`);
}

/** The JSON object a call printed on its last line. Null when it is missing or cut off. */
export function readOutput(stdout: string | undefined): Record<string, unknown> | null {
  const line = (stdout ?? '').trim().split('\n').pop() ?? '';
  try {
    const o: unknown = JSON.parse(line);
    return o && typeof o === 'object' ? (o as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/**
 * A new session's id. The Firecrawl plan caps jobs running at once, scrapes
 * included, so a refusal for that is retried for a few seconds.
 */
async function openSession(client: LiveBrowserClient, ttl: number): Promise<string | null> {
  for (let attempt = 1; ; attempt++) {
    try {
      const session = await client.browser({ ttl });
      return session.success && session.id ? session.id : null;
    } catch (err) {
      if (attempt === OPEN_ATTEMPTS || !/concurrent/i.test(err instanceof Error ? err.message : '')) throw err;
      await new Promise((r) => setTimeout(r, OPEN_RETRY_MS));
    }
  }
}

/**
 * Opens a session, captures, and always closes it. Throws when the session
 * can't be opened or no frame came back.
 */
export async function liveCapture(client: LiveBrowserClient, url: string, extraWaitMs = 0): Promise<LiveCapture> {
  const t0 = Date.now();
  const id = await openSession(client, Math.ceil((LIVE_CAPTURE_MAX_MS + extraWaitMs) / 1000) + 30);
  if (!id) throw new Error('Firecrawl did not open a browser session');
  const run = async (code: string, timeout: number) => {
    const res = await client.browserExecute(id, { code, language: 'node', timeout }).catch(() => null);
    return readOutput(res?.stdout);
  };
  try {
    const opened = await run(openCode(url, extraWaitMs), 35 + Math.ceil(extraWaitMs / 1000));
    if (!opened) throw new Error('The browser session could not open the page');
    // chrome-error:// and about:blank: the navigation itself failed.
    if (!/^https?:/i.test(str(opened.url) ?? '')) throw new Error('The page did not load in the browser session');

    const frames: Buffer[] = [];
    const gates: Gate[] = [];
    for (const [i, pause] of LIVE_FRAME_PAUSES_MS.entries()) {
      if (Date.now() - t0 - extraWaitMs > FRAMES_UNTIL_MS) break;
      const out = await run(frameCode(pause, MAX_GATES - gates.length, i === LIVE_FRAME_PAUSES_MS.length - 1), i === 0 ? 36 : 24);
      for (const raw of Array.isArray(out?.gates) ? out.gates : []) {
        const gate = parseGate(raw);
        if (gate) gates.push(gate);
      }
      const jpeg = str(out?.jpeg);
      if (jpeg) frames.push(Buffer.from(jpeg, 'base64'));
    }
    if (frames.length === 0) throw new Error('The browser session returned no frames');

    const read = await run(readCode(), 15);
    return {
      frames,
      measured: parseMeasurement([{ value: read?.measured }]),
      html: str(read?.html),
      text: str(read?.text) ?? '',
      finalUrl: str(read?.url) ?? str(opened.url),
      gates,
    };
  } finally {
    await client.deleteBrowser(id).catch(() => {});
  }
}

const GATE_WORDS: Record<GateKind, string> = {
  age: 'age check',
  consent: 'cookie banner',
  country: 'country picker',
  enter: 'enter screen',
  popup: 'popup',
};

/** "age check, cookie banner": what was cleared, for notes and logs. */
export function describeGates(gates: Gate[]): string {
  return [...new Set(gates.map((g) => GATE_WORDS[g.kind]))].join(', ');
}

/**
 * Whether the first scrape read a gate rather than the site. A cookie banner
 * or popup sits on top of the real page; these three can replace it.
 */
export function replacedThePage(gates: Gate[]): boolean {
  return gates.some((g) => g.kind === 'age' || g.kind === 'country' || g.kind === 'enter');
}
