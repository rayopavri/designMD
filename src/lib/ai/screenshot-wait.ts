/**
 * How long the admin Re-capture waits before taking the screenshot.
 *
 * The default capture waits about 3.6s after the page loads, which catches
 * sites with an intro loader or entrance animation mid-way (a purple loading
 * screen instead of the homepage). An editor can instead pick:
 *   - 'settle': wait until the page has loaded (fonts and images included),
 *     no finite keyframe animation is still moving, and no element, text or
 *     class in an element covering 5% of the view or more has changed for
 *     SETTLE_QUIET_MS (small ones run tickers and typewriter lines forever), after at least SETTLE_MIN_MS and
 *     up to SETTLE_MAX_MS. Looping animations never end, and inline `style`
 *     updates and CSS transitions are hover or magnetic micro-motion that
 *     some sites run forever (laboiteaslides.fr: ~25 style writes a second
 *     on its links), so all three are ignored. It also waits while a visible
 *     element named like a loader (preloader, loader, loading, splash, or
 *     aria-busy) covers a tenth of the view or more, since a still loader
 *     screen changes nothing until a script removes it.
 *     A page that keeps changing for good is captured at the cap.
 *   - a fixed delay in seconds, for pages the check above can't read (a
 *     canvas or WebGL intro changes no DOM).
 *
 * Pure: no env or network, so it can be tested directly.
 */

export const SCREENSHOT_WAITS = ['standard', 'settle', '5', '10', '20'] as const;
export type ScreenshotWait = (typeof SCREENSHOT_WAITS)[number];

/** Longest the 'settle' wait runs before capturing anyway. */
export const SETTLE_MAX_MS = 15_000;
/** How long the DOM must stay unchanged to count as settled. */
export const SETTLE_QUIET_MS = 1_200;
/** Shortest 'settle' wait, so a page is never caught before its loader starts. */
export const SETTLE_MIN_MS = 2_000;

/** The waits Re-capture offers. Its live browser takes several frames, so
 *  'settle' adds nothing there. */
export const RECAPTURE_WAITS = ['standard', '5', '10', '20'] as const satisfies readonly ScreenshotWait[];

/** Labels for the admin picker, in display order. */
export const SCREENSHOT_WAIT_LABELS: Record<ScreenshotWait, string> = {
  standard: 'Standard wait',
  settle: 'Until the page settles (up to 15s)',
  '5': 'Wait 5s more',
  '10': 'Wait 10s more',
  '20': 'Wait 20s more',
};

/** Reads the wait from a request body; anything unknown is 'standard'. */
export function parseScreenshotWait(value: unknown): ScreenshotWait {
  const s = typeof value === 'number' ? String(value) : value;
  return typeof s === 'string' && (SCREENSHOT_WAITS as readonly string[]).includes(s)
    ? (s as ScreenshotWait)
    : 'standard';
}

/** Milliseconds the wait adds before the capture, at most. */
export function screenshotWaitMaxMs(wait: ScreenshotWait): number {
  if (wait === 'standard') return 0;
  if (wait === 'settle') return SETTLE_MAX_MS;
  return Number(wait) * 1000;
}

/**
 * Browser script for the 'settle' wait. Load, fonts and the images in view
 * are each waited for at most 8s; lazy or off-screen images never load
 * without a scroll, so they are skipped. Runs as a Firecrawl executeJavascript
 * action. Firecrawl awaits the promise the expression returns, so the
 * screenshot is taken only once it resolves. Returns a small JSON summary.
 */
export function settleScript(
  maxMs: number = SETTLE_MAX_MS,
  quietMs: number = SETTLE_QUIET_MS,
  minMs: number = SETTLE_MIN_MS,
): string {
  return `(async () => {
  const start = Date.now();
  const max = ${Math.max(0, Math.floor(maxMs))};
  const quiet = ${Math.max(0, Math.floor(quietMs))};
  const min = ${Math.max(0, Math.floor(minMs))};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const left = () => max - (Date.now() - start);
  const LOAD_CAP = 8000;
  // Load, fonts and the images in view, each capped. Lazy or off-screen
  // images never load without a scroll, so they are not waited for.
  const loadCap = (p) => Promise.race([p, sleep(Math.max(0, Math.min(left(), LOAD_CAP)))]);
  try {
    if (document.readyState !== 'complete') {
      await loadCap(new Promise((r) => window.addEventListener('load', r, { once: true })));
    }
    if (document.fonts && document.fonts.ready) await loadCap(document.fonts.ready);
    const inView = (el) => {
      const r = el.getBoundingClientRect();
      return r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth;
    };
    const pending = Array.from(document.images).filter((img) => !img.complete && img.loading !== 'lazy' && inView(img));
    await loadCap(Promise.all(pending.map((img) => new Promise((r) => {
      img.addEventListener('load', r, { once: true });
      img.addEventListener('error', r, { once: true });
    }))));
  } catch (e) {}
  // Finite animations that are still moving. One whose clock hasn't advanced
  // since the last check is stuck (seen in headless runs) and never ends.
  const lastTime = new Map();
  const finiteRunning = () => {
    if (!document.getAnimations) return 0;
    return document.getAnimations().filter((a) => {
      if (a.playState !== 'running') return false;
      if (typeof CSSTransition !== 'undefined' && a instanceof CSSTransition) return false;
      const t = a.effect && a.effect.getComputedTiming ? a.effect.getComputedTiming() : null;
      if (!t || !Number.isFinite(t.endTime)) return false;
      const now = a.currentTime;
      const moved = !lastTime.has(a) || lastTime.get(a) !== now;
      lastTime.set(a, now);
      return moved;
    }).length;
  };
  // A loader screen that sits still until a script removes it changes
  // nothing, so wait while one is visible and covers a real part of the view.
  const loaderSelector = '[class*="preload" i],[id*="preload" i],[class*="loader" i],[id*="loader" i],'
    + '[class*="loading" i],[id*="loading" i],[class*="splash" i],[id*="splash" i],[aria-busy="true"]';
  const loaderVisible = () => {
    const viewArea = window.innerWidth * window.innerHeight;
    const nodes = Array.from(document.querySelectorAll(loaderSelector)).slice(0, 200);
    return nodes.some((el) => {
      const r = el.getBoundingClientRect();
      const w = Math.min(r.right, window.innerWidth) - Math.max(r.left, 0);
      const h = Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0);
      if (w <= 0 || h <= 0 || w * h < viewArea * 0.1) return false;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) <= 0.05) return false;
      // A loader that stays in the page once done is see-through: count it
      // only while it paints a background.
      const bg = cs.backgroundColor.match(/[\\d.]+/g);
      const bgAlpha = !bg ? 0 : bg.length >= 4 ? Number(bg[3]) : 1;
      return bgAlpha > 0.5 || cs.backgroundImage !== 'none';
    });
  };
  let lastChange = Date.now();
  // Changes inside small elements (a ticker, a typewriter line, a counter)
  // can run forever; a loader leaving the page changes a large one.
  let lastKind = null;
  const bigEnough = (el) => {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    return r.width * r.height >= window.innerWidth * window.innerHeight * 0.05;
  };
  const observer = new MutationObserver((records) => {
    for (const r of records.slice(0, 50)) {
      if (r.type === 'attributes' && r.attributeName === 'style') continue;
      const el = r.target && r.target.nodeType === 1 ? r.target : r.target && r.target.parentElement;
      if (!bigEnough(el)) continue;
      lastChange = Date.now();
      lastKind = r.type + (r.attributeName ? ':' + r.attributeName : '') + ' on ' + el.tagName.toLowerCase();
    }
  });
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  let settled = false;
  let waitingOn = 'minimum';
  while (left() > 0) {
    const moving = finiteRunning();
    if (Date.now() - start < min) waitingOn = 'minimum';
    else if (moving > 0) waitingOn = 'animation';
    else if (Date.now() - lastChange < quiet) waitingOn = 'changes';
    else if (loaderVisible()) waitingOn = 'loader';
    else { settled = true; waitingOn = null; break; }
    await sleep(200);
  }
  observer.disconnect();
  return JSON.stringify({ waitedMs: Date.now() - start, settled, waitingOn, lastChange: lastKind });
})()`;
}
