/**
 * Firecrawl client — scrapes a URL into clean markdown + design tokens.
 *
 * Uses the v2 SDK (`Firecrawl` class, `scrape()` / `map()` / `batchScrape()`)
 * which is the canonical API for the `branding` format. The v2 endpoint
 * returns a `BrandingProfile` with renderer-extracted color scheme,
 * primary/secondary/accent/semantic colors, typography families/sizes,
 * spacing, component-level tokens, and brand assets — the highest-fidelity
 * design-token source we have access to.
 */
import Firecrawl, {
  type Document,
  type BrandingProfile,
  type FormatOption,
  type ScrapeOptions,
  type ActionOption,
} from '@mendable/firecrawl-js';
import { env } from '@/lib/env';

import { extractBrandLogoUrl, pickBrandLogoUrl } from './logo-extract';
import { MEASURE_PAGE_SCRIPT, parseMeasurement, type PageMeasurement } from '@/lib/generator/measure-page';
import { perf } from '@/lib/generator/perf-log';
import { liveCapture, LIVE_CAPTURE_MAX_MS, type LiveCapture } from './live-capture';
import { SETTLE_MAX_MS, screenshotWaitMaxMs, settleScript, type ScreenshotWait } from './screenshot-wait';
import { safeDiagnosticErrorDetail, safeDiagnosticUrl } from '@/lib/security/diagnostics';

/**
 * Re-export the SDK's BrandingProfile under the legacy name so downstream
 * consumers (gemini.ts, scrape-and-extract.ts) keep working without churn.
 * BrandingProfile is the v2 superset of what we used to declare locally —
 * adds `success`/`warning`/`error` semantic colors, `components.*` button
 * and input styling, `personality`, `animations`, `layout`, etc.
 */
export type FirecrawlBranding = BrandingProfile;

let _client: Firecrawl | null = null;

function client(): Firecrawl {
  if (_client) return _client;
  if (!env.FIRECRAWL_API_KEY) {
    throw new Error('FIRECRAWL_API_KEY is not configured');
  }
  _client = new Firecrawl({ apiKey: env.FIRECRAWL_API_KEY });
  return _client;
}

/**
 * Hard client-side timeout for Firecrawl SDK calls. The SDK's own `timeout`
 * option is server-side — Firecrawl honors it for the headless render but
 * the underlying fetch can still hang indefinitely if the server keeps the
 * connection open (observed on JS-heavy marketing sites like framer.com).
 * Without this, the only thing that catches a hang is the worker-level
 * 290s watchdog, and QStash's 1 retry then doubles that to ~580s of "stuck"
 * UI before the row gets marked failed.
 *
 * The underlying SDK promise is intentionally left unresolved — Node will
 * GC it once the worker returns. Worst case we pay one extra Firecrawl
 * credit; the alternative (hung worker) is much worse.
 */
async function withClientTimeout<T>(
  op: () => Promise<T>,
  budgetMs: number,
  label: string,
): Promise<T> {
  return Promise.race([
    op(),
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error(`${label} timed out after ${budgetMs}ms (client-side)`)),
        budgetMs,
      ).unref(),
    ),
  ]);
}

export interface ScrapeResult {
  url: string;
  title: string;
  description: string;
  markdown: string;
  html: string | null;
  screenshotUrl: string | null;
  ogImageUrl: string | null;
  brandLogoUrl: string | null;
  language: string | null;
  statusCode: number | null;
  /** Page URL after redirects, when Firecrawl reports one. */
  finalUrl?: string | null;
  /** Firecrawl renderer-extracted branding data — highest-confidence design tokens. */
  branding: BrandingProfile | null;
  /** In-browser measurement (measure-page.ts). Null when the capture ran without
   *  actions (timeout/plain fallbacks) or the script returned nothing usable. */
  measured?: PageMeasurement | null;
  /** The same measurement at phone width (scrapeUrlSmart's mobile pass). Null when
   *  it failed, timed out or did not run at a phone-sized viewport. */
  mobileMeasured?: PageMeasurement | null;
  /** Extra views for the vision model, besides the first-screen screenshot:
   *  the homepage further down, at phone width, and one other page. */
  views?: PageView[];
}

export interface PageView {
  kind: 'below-fold' | 'phone' | 'subpage';
  /** Short label the model sees before the image. */
  label: string;
  url: string;
  /** A full-page screenshot: extraction sends slices below the first screen. */
  slices?: boolean;
}

const MAX_MARKDOWN_CHARS = 80_000; // ~20k tokens; Gemini Flash handles plenty more, but we cap for cost/safety

// ─── Subpage selection ───────────────────────────────────────
//
// The homepage shows the marketing layer. Other page types show what it
// lacks: pricing (dense tables, plan cards), product/feature pages (more
// components), signup/login (forms, inputs, errors) and brand/press pages
// (the brand's own rules). We take one URL per type, in this order.

export type SubpageType = 'brand' | 'pricing' | 'product' | 'signup' | 'docs' | 'article';

const SUBPAGE_TYPES: Array<{ type: SubpageType; segment: RegExp; minDepth?: number }> = [
  { type: 'brand', segment: /^(?:brand|brand-?(?:guidelines|assets|book|kit)|design(?:-?system)?|style-?guide|press|press-?kit|media(?:-?kit)?|newsroom)$/i },
  { type: 'pricing', segment: /^(?:pricing|plans|plans-?and-?pricing)$/i },
  { type: 'product', segment: /^(?:product|products|features|platform|solutions|how-it-works|tour|overview)$/i },
  { type: 'signup', segment: /^(?:sign-?up|register|get-?started|join|start|signin|sign-?in|log-?in)$/i },
  { type: 'docs', segment: /^(?:docs|documentation|developers?|guides?|help|support)$/i },
  // A single post, not the index: its body copy is the long-form voice.
  { type: 'article', segment: /^(?:blog|news|stories|articles|posts|journal|insights)$/i, minDepth: 2 },
];

/** Most subpages scraped next to the homepage (Firecrawl Hobby: 5 concurrent). */
export const MAX_SUBPAGES = 4;

/** Firecrawl's own limit for a map (sitemap + crawl discovery). */
export const MAP_SERVER_TIMEOUT_MS = 10_000;
/** Our cutoff for the map call: the server limit plus network latency. */
export const MAP_CLIENT_TIMEOUT_MS = 13_000;

/** First path segment that looks like a locale ("fr", "en-gb", "pt_BR"). */
const LOCALE_SEGMENT = /^[a-z]{2}(?:[-_][a-z]{2,4})?$/i;

const bareHost = (host: string) => host.replace(/^www\./i, '').toLowerCase();

/**
 * Picks up to `max` subpages from discovered links, one per page type in
 * SUBPAGE_TYPES order. Same site only, no files, not the homepage. Within a
 * type the shortest path wins, and paths without a locale prefix beat
 * localized copies.
 */
export function pickSubpages(
  urls: string[],
  baseUrl: string,
  max = MAX_SUBPAGES,
): Array<{ url: string; type: SubpageType }> {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return [];
  }
  const basePath = base.pathname.replace(/\/$/, '');
  const baseLocalized = LOCALE_SEGMENT.test(basePath.split('/').filter(Boolean)[0] ?? '');

  const best = new Map<SubpageType, { url: string; rank: number }>();
  const seen = new Set<string>();
  for (const raw of urls) {
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      continue;
    }
    if (bareHost(u.hostname) !== bareHost(base.hostname)) continue;
    if (/\.[a-z0-9]{2,5}$/i.test(u.pathname) && !/\.html?$/i.test(u.pathname)) continue;
    const pathname = u.pathname.replace(/\/$/, '');
    if (pathname === basePath || seen.has(pathname)) continue;
    seen.add(pathname);

    let segments = pathname.split('/').filter(Boolean);
    const localized = !baseLocalized && segments.length > 1 && LOCALE_SEGMENT.test(segments[0]);
    if (localized) segments = segments.slice(1);
    if (segments.length === 0) continue;

    const match = SUBPAGE_TYPES.find(
      (t) => t.segment.test(segments[0]) && segments.length >= (t.minDepth ?? 1),
    );
    if (!match) continue;
    // Lower is better: a localized copy only wins when nothing else matched.
    const rank = (localized ? 1000 : 0) + segments.length * 100 + pathname.length;
    const current = best.get(match.type);
    if (!current || rank < current.rank) best.set(match.type, { url: u.origin + u.pathname, rank });
  }

  const picked: Array<{ url: string; type: SubpageType }> = [];
  for (const { type } of SUBPAGE_TYPES) {
    const hit = best.get(type);
    if (hit) picked.push({ url: hit.url, type });
    if (picked.length >= max) break;
  }
  return picked;
}

// ─── Page text budget ────────────────────────────────────────
//
// The extraction prompt reads the first 12k characters of page text and the
// author prompt the first 10k. With subpages, the combined text is held under
// that so every page reaches both models instead of being cut off after the
// homepage.

/** Total page text when subpages are included. */
export const PAGE_TEXT_BUDGET = 10_000;
/** Subpages share at most this much of the budget, ... */
const SUBPAGE_TEXT_SHARE = 5_000;
/** ... and no one subpage takes more than this. */
const MAX_SUBPAGE_CHARS = 2_000;

/** Cuts text to `max` characters, at a line break when one is close. */
export function clipText(text: string, max: number): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const lastBreak = cut.lastIndexOf('\n');
  return (lastBreak > max * 0.7 ? cut.slice(0, lastBreak) : cut).trimEnd();
}

/**
 * Homepage text plus each subpage's text, each clipped to its share so the
 * whole stays within PAGE_TEXT_BUDGET. The homepage gets what the subpages
 * leave.
 */
export function mergePageText(
  homeMarkdown: string,
  subpages: Array<{ type: string; path: string; markdown: string }>,
): string {
  const each = Math.min(MAX_SUBPAGE_CHARS, Math.floor(SUBPAGE_TEXT_SHARE / Math.max(1, subpages.length)));
  const sections = subpages
    .map((p) => ({ ...p, text: clipText(p.markdown, each) }))
    .filter((p) => p.text)
    .map((p) => `\n\n---\nPage: ${p.type} (${p.path})\n\n${p.text}`);
  const subText = sections.join('');
  return clipText(homeMarkdown, PAGE_TEXT_BUDGET - subText.length) + subText;
}

// ─── Smart multi-page scrape ─────────────────────────────────

/**
 * Smart scrape: always starts with a full single-page scrape, then
 * discovers design-relevant subpages via map() and batch-scrapes the
 * top 3. Subpage markdown is merged into the primary result so Gemini
 * receives richer context for token extraction.
 *
 * Both the discovery and batch steps are best-effort — any failure
 * returns the primary result unchanged so the job never fails because
 * of the enrichment path.
 */
export interface SmartScrapeOptions {
  searchQuery?: string;
  /**
   * When false, a bot-blocked site fails with SITE_BLOCKED at once instead of
   * paying for the enhanced-proxy retry (economy runs). Default true.
   */
  escalateBlocked?: boolean;
}

export async function scrapeUrlSmart(url: string, opts?: SmartScrapeOptions): Promise<ScrapeResult> {
  // The phone-width measurement runs alongside the desktop capture, so it
  // adds a Firecrawl credit but no wall time unless it is the slower of the
  // two (its own client timeout caps that). It never fails the run.
  const mobile = scrapeMobileMeasurement(url);
  const desktop = await scrapeUrlSmartDesktop(url, opts);
  const phone = await mobile;
  const views = [
    ...(desktop.views ?? []),
    ...(phone?.screenshotUrl ? [{ kind: 'phone' as const, label: 'The homepage on a phone, 390px wide', url: phone.screenshotUrl }] : []),
  ];
  return { ...desktop, mobileMeasured: phone?.measured ?? null, views };
}

/** Widest viewport we accept as a phone measurement. */
const MAX_MOBILE_VIEWPORT = 600;
const MOBILE_TIMEOUT_MS = 30_000 + SETTLE_MAX_MS;
const MOBILE_VIEWPORT_FORMAT: FormatOption = { type: 'screenshot', viewport: { width: 390, height: 844 }, quality: 75 };

/**
 * Runs the measurement script once more with Firecrawl's mobile emulation
 * (no branding), for the Responsive section's desktop-vs-phone comparison;
 * the phone screenshot goes to the vision model. Null on any failure or when
 * the page did not render at phone width.
 */
export async function scrapeMobileMeasurement(
  url: string,
): Promise<{ measured: PageMeasurement; screenshotUrl: string | null } | null> {
  const start = Date.now();
  try {
    const doc: Document = await withClientTimeout(
      () =>
        client().scrape(url, {
          // The screenshot's viewport is what sets the page width, since the
          // mobile flag alone leaves some sites at 1440px.
          formats: ['markdown', MOBILE_VIEWPORT_FORMAT],
          onlyMainContent: true,
          waitFor: 1_000,
          timeout: MOBILE_TIMEOUT_MS,
          blockAds: true,
          mobile: true,
          // A cached copy can be the desktop render of the same URL.
          maxAge: 0,
          actions: CAPTURE_ACTIONS,
        }),
      MOBILE_TIMEOUT_MS + 5_000,
      `firecrawl mobile scrape(${url})`,
    );
    const actions = (doc as { actions?: { javascriptReturns?: Array<{ type?: string; value?: unknown }> } }).actions;
    const measured = parseMeasurement(actions?.javascriptReturns);
    const width = measured?.viewport?.w ?? 0;
    if (!measured || width <= 0 || width > MAX_MOBILE_VIEWPORT) {
      perf('scrape.mobile', 'skip', Date.now() - start, { width });
      return null;
    }
    perf('scrape.mobile', 'ok', Date.now() - start, { width, screenshot: Boolean(doc.screenshot) });
    return { measured, screenshotUrl: doc.screenshot ?? null };
  } catch (err) {
    perf('scrape.mobile', 'err', Date.now() - start, { error: safeDiagnosticErrorDetail(err) });
    return null;
  }
}

async function scrapeUrlSmartDesktop(url: string, opts?: SmartScrapeOptions): Promise<ScrapeResult> {
  // Total Firecrawl budget. The scrape-and-extract worker runs on Vercel Pro
  // (300s standard / 800s Fluid cap — see TECH-STACK.md) with maxDuration
  // pinned to 300s and a 290s watchdog; Phase 1 also runs Gemini brand
  // extraction (~8-25s), orphan resolution (~50ms), DB writes (~200ms), and
  // QStash enqueue (~500ms), so we keep Firecrawl under 120s. The pre-step
  // budget checks below assume the worst-case per-step wrapper budgets and
  // subtract them from this number — slow primaries cause enrichment to skip
  // rather than risk pushing the worker past the watchdog.
  const FIRECRAWL_BUDGET_MS = 120_000;
  const start = Date.now();

  // Step 1: Full primary scrape (screenshot + html + branding).
  let primary: ScrapeResult;
  try {
    primary = await scrapeUrl(url, { escalateBlocked: opts?.escalateBlocked });
  } catch (err) {
    perf('scrape.primary', 'err', Date.now() - start, {
      error: safeDiagnosticErrorDetail(err),
    });
    throw err;
  }
  const afterPrimary = Date.now() - start;
  perf('scrape.primary', 'ok', afterPrimary);

  // Skip map() if the primary ate enough of our budget that adding
  // map (13s) + batch (15s) would overrun. -16s = map wrapper +
  // small headroom; if a successful map() pushes us past the batch
  // threshold we'll skip batch on the next check.
  if (afterPrimary > FIRECRAWL_BUDGET_MS - MAP_CLIENT_TIMEOUT_MS - 3_000) {
    console.warn(
      `[firecrawl] skipping enrichment for ${safeDiagnosticUrl(url)} — primary used ${afterPrimary}ms of ${FIRECRAWL_BUDGET_MS}ms budget`,
    );
    return primary;
  }

  // Step 2: Discover subpages. Firecrawl's map usually takes 4-8s on a
  // marketing site (measured 2026-12-20; it was under 3s when this was
  // first tuned). With a 3s server timeout about 80% of maps failed and
  // runs lost their pricing/product/docs subpages, so the server gets 10s
  // and the client wrapper a little more for latency. Warn-log when we do
  // trip either, so a regression in this path is visible.
  // No search filter by default: pickSubpages chooses by page type, and a
  // search would hide pages like /pricing that don't mention design words.
  let picked: Array<{ url: string; type: SubpageType }> = [];
  const mapStart = Date.now();
  try {
    const mapped = await withClientTimeout(
      () =>
        client().map(url, {
          limit: 100,
          timeout: MAP_SERVER_TIMEOUT_MS,
          ...(opts?.searchQuery ? { search: opts.searchQuery } : {}),
        }),
      MAP_CLIENT_TIMEOUT_MS,
      `firecrawl map(${url})`,
    );
    if (mapped.links?.length) {
      // v2 map returns SearchResultWeb[] (objects with url/title/description);
      // we only need URL strings.
      picked = pickSubpages(
        mapped.links.map((l) => l.url),
        url,
      );
    }
    perf('scrape.map', 'ok', Date.now() - mapStart, {
      links: mapped.links?.length ?? 0,
      picked: picked.length,
      types: picked.map((p) => p.type).join('+') || 'none',
    });
  } catch (err) {
    perf('scrape.map', 'err', Date.now() - mapStart, {
      error: safeDiagnosticErrorDetail(err),
    });
    console.warn(
      `[firecrawl] map enrichment skipped for ${safeDiagnosticUrl(url)}: ${safeDiagnosticErrorDetail(err)}`,
    );
    return primary;
  }

  if (picked.length === 0) return primary;

  // Skip batch if too much budget has been spent already. Batch wrapper
  // is 15s; -16_000 means we only enter batch when ≥16s of budget remain
  // (i.e. elapsed < 104s) so we never push firecrawl past ~119s total.
  const afterMap = Date.now() - start;
  if (afterMap > FIRECRAWL_BUDGET_MS - 16_000) {
    console.warn(
      `[firecrawl] skipping batch enrichment for ${safeDiagnosticUrl(url)} — ${afterMap}ms elapsed before batch could start`,
    );
    return primary;
  }

  // Step 3: Batch-scrape the picked subpages in parallel (markdown only).
  // Firecrawl Hobby supports 5 concurrent scrapes and the primary is done,
  // so MAX_SUBPAGES (4) fit at once. Per-page server timeout is 8s. The SDK
  // reads pollInterval and timeout in SECONDS (an earlier 750 meant one poll
  // every 12.5 minutes, so this step never returned a page): poll every second,
  // let the SDK stop at 18s, and keep the 20s wrapper as a backstop.
  const typeByPath = new Map(picked.map((p) => [new URL(p.url).pathname.replace(/\/$/, ''), p.type]));
  let subpages: Array<{ type: string; path: string; markdown: string }> = [];
  // One other page is also screenshotted for the vision model, alongside the
  // batch (one more concurrent scrape, still within Hobby's 5).
  const subpageShot = captureSubpageView(picked);
  const withShot = async (result: ScrapeResult): Promise<ScrapeResult> => {
    const view = await subpageShot;
    return view ? { ...result, views: [...(result.views ?? []), view] } : result;
  };
  const batchStart = Date.now();
  try {
    const batch = await withClientTimeout(
      () =>
        client().batchScrape(
          picked.map((p) => p.url),
          {
            options: {
              formats: ['markdown'],
              onlyMainContent: true,
              timeout: 8_000,
            },
            pollInterval: 1,
            timeout: 18,
          },
        ),
      20_000,
      `firecrawl batchScrape(${picked.length})`,
    );
    subpages = (batch.data ?? [])
      .filter((d) => d.markdown?.trim())
      .map((d) => {
        const source = d.metadata?.sourceURL ?? '';
        let path = source;
        try {
          path = new URL(source).pathname.replace(/\/$/, '');
        } catch {
          // keep the raw value
        }
        return { type: typeByPath.get(path) ?? 'page', path: path || '/', markdown: d.markdown ?? '' };
      });
    perf('scrape.batch', 'ok', Date.now() - batchStart, { pages: subpages.length });
  } catch (err) {
    perf('scrape.batch', 'err', Date.now() - batchStart, {
      error: safeDiagnosticErrorDetail(err),
    });
    console.warn(
      `[firecrawl] batchScrape enrichment skipped for ${safeDiagnosticUrl(url)}: ${safeDiagnosticErrorDetail(err)}`,
    );
    return withShot(primary);
  }

  if (subpages.length === 0) return withShot(primary);

  // Step 4: Merge within the page text budget so every page reaches the models.
  const merged = mergePageText(primary.markdown, subpages);
  perf('scrape.merge', 'ok', 0, { chars: merged.length, pages: subpages.length });
  return withShot({ ...primary, markdown: merged });
}

/** Page types worth a screenshot, most useful first: they show components the homepage rarely has. */
export const SUBPAGE_SHOT_ORDER: SubpageType[] = ['pricing', 'signup', 'product', 'docs', 'brand', 'article'];
const SUBPAGE_SHOT_TIMEOUT_MS = 20_000;
const SUBPAGE_LABELS: Record<SubpageType, string> = {
  pricing: 'The pricing page',
  signup: 'The sign-up or log-in page',
  product: 'A product or feature page',
  docs: 'A documentation page',
  brand: 'The brand, press or design page',
  article: 'An article or blog page',
};

/** Screenshot of the most useful picked subpage, or null. Never throws. */
async function captureSubpageView(picked: Array<{ url: string; type: SubpageType }>): Promise<PageView | null> {
  const page = SUBPAGE_SHOT_ORDER.map((t) => picked.find((p) => p.type === t)).find(Boolean);
  if (!page) return null;
  const t0 = Date.now();
  try {
    const doc: Document = await withClientTimeout(
      () =>
        client().scrape(page.url, {
          formats: [SCREENSHOT_FORMAT],
          waitFor: 500,
          timeout: SUBPAGE_SHOT_TIMEOUT_MS,
          blockAds: true,
          actions: [{ type: 'executeJavascript', script: settleScript(8_000) }, ...PREP_ACTIONS.slice(1)],
        }),
      SUBPAGE_SHOT_TIMEOUT_MS + 4_000,
      `firecrawl subpage screenshot(${page.url})`,
    );
    perf('scrape.subpage-shot', doc.screenshot ? 'ok' : 'err', Date.now() - t0, { type: page.type });
    if (!doc.screenshot) return null;
    let path = page.url;
    try {
      path = new URL(page.url).pathname;
    } catch {
      // keep the URL
    }
    return { kind: 'subpage', label: `${SUBPAGE_LABELS[page.type]} (${path})`, url: doc.screenshot };
  } catch (err) {
    perf('scrape.subpage-shot', 'err', Date.now() - t0, { type: page.type, error: safeDiagnosticErrorDetail(err) });
    return null;
  }
}

// ─── Screenshot capture config ───────────────────────────────
//
// Capture at a 1440×900 desktop viewport (16:10). This is the breakpoint the
// site renders at AND it matches the aspect ratio of the 1200×750 storage card
// in src/lib/storage/screenshots.ts — so the sharp `cover` resize there becomes
// a clean proportional downscale instead of slicing the left/right edges.
// quality:90 keeps text crisp before our own webp re-encode.
const SCREENSHOT_FORMAT: FormatOption = {
  type: 'screenshot',
  viewport: { width: 1440, height: 900 },
  quality: 90,
};

// Generic, site-agnostic overlay cleanup. We scrape arbitrary user-submitted
// URLs, so per-site click selectors don't generalize (a missing selector makes
// the whole scrape fail). executeJavascript is the safe generic tool — it
// no-ops when nothing matches instead of erroring. We only remove fixed/sticky
// consent bars and fixed full-screen modal backdrops, leaving absolutely-
// positioned decorative hero overlays intact.
const DISMISS_OVERLAYS = `
try {
  for (const el of [document.documentElement, document.body]) {
    el.style.overflow = '';
    el.style.position = '';
  }
  const consent = '#onetrust-consent-sdk,#onetrust-banner-sdk,#CybotCookiebotDialog,.cky-consent-container,.cc-window,[id*="cookie" i],[class*="cookie" i],[id*="consent" i],[class*="consent" i],[class*="gdpr" i],[aria-label*="cookie" i]';
  document.querySelectorAll(consent).forEach((el) => {
    const s = getComputedStyle(el);
    if (s.position === 'fixed' || s.position === 'sticky' || el.getBoundingClientRect().height >= 60) el.remove();
  });
  const modal = '[role="dialog"],[aria-modal="true"],[class*="modal" i],[class*="popup" i],[class*="overlay" i],[class*="backdrop" i]';
  document.querySelectorAll(modal).forEach((el) => {
    const s = getComputedStyle(el);
    if (s.position === 'fixed' && el.getBoundingClientRect().height >= 120) el.remove();
  });
} catch (e) {}
`.trim();

// Run in the live browser before the screenshot fires: let the page settle,
// close generic modals (Escape closes focus-trapped dialogs without needing a
// selector), strip surviving consent/overlay layers, then settle once more.
// Ordering matters — many popups appear *after* initial load, so dismissal must
// come after the first wait, and the trailing wait lets layout reflow.
const PREP_ACTIONS: ActionOption[] = [
  { type: 'wait', milliseconds: 2000 },
  { type: 'press', key: 'Escape' },
  { type: 'executeJavascript', script: DISMISS_OVERLAYS },
  { type: 'wait', milliseconds: 600 },
];

// The pipeline capture waits until the page settles (screenshot-wait.ts:
// load, fonts, intro animations and loader screens, at most SETTLE_MAX_MS)
// instead of a fixed 2s, then dismisses overlays and measures the settled
// page (measure-page.ts). Not used by the screenshot-only recapture.
const CAPTURE_ACTIONS: ActionOption[] = [
  { type: 'executeJavascript', script: settleScript() },
  ...PREP_ACTIONS.slice(1),
  { type: 'executeJavascript', script: MEASURE_PAGE_SCRIPT },
];

// Firecrawl's browser lays the page out in a very tall window (innerHeight
// 100000), so scrolling moves nothing. One full-page screenshot, taken after
// the measurement, shows everything below the first screen; extraction cuts
// it into a few slices (gemini.ts). The main screenshot (the screenshot
// format) is still taken last, at 1440×900.
const DESKTOP_CAPTURE_ACTIONS: ActionOption[] = [
  ...CAPTURE_ACTIONS,
  { type: 'screenshot', fullPage: true, viewport: { width: 1440, height: 900 }, quality: 70 },
];
/** Time the full-page screenshot adds to a capture. */
const FULL_PAGE_SHOT_MS = 5_000;

/** The full-page screenshot as a view the extraction cuts into slices. */
export function fullPageView(screenshots: string[] | undefined): PageView[] {
  const url = screenshots?.[0];
  return url ? [{ kind: 'below-fold', label: 'The homepage further down', url, slices: true }] : [];
}

// ─── Soft-block / anti-bot detection ─────────────────────────
//
// Cloudflare / Turnstile / DataDome challenge pages frequently return HTTP 200
// with challenge HTML or near-empty content rather than a 4xx, so the
// error-message checks in scrapeUrl()'s catch never see them. looksBlocked()
// catches those: a blocking status code, known challenge markers, or thin
// content with no renderer-extracted branding to fall back on.
const BLOCKED_STATUS = new Set([401, 403, 429]);
const CHALLENGE_MARKERS =
  /just a moment|checking your browser|cf-browser-verification|challenge-platform|cf-turnstile|challenges\.cloudflare\.com|datadome|captcha-delivery|px-captcha|enable javascript and cookies|attention required/i;

function looksBlocked(
  result: Pick<ScrapeResult, 'statusCode' | 'markdown' | 'html' | 'branding'>,
): boolean {
  if (result.statusCode != null && BLOCKED_STATUS.has(result.statusCode)) return true;
  if (CHALLENGE_MARKERS.test(`${result.markdown ?? ''}\n${result.html ?? ''}`)) return true;
  // Thin content is only a block signal when the renderer also extracted no
  // branding — a visual landing page can be text-thin yet still scrape fine.
  if ((result.markdown ?? '').trim().length < 200 && !result.branding) return true;
  return false;
}

// ─── Pages that answered with an error ───────────────────────
//
// A 404 page or a server error page can still carry the site's branding, so
// without this check we would write a DESIGN.md from an error page. A 5xx
// that shows an anti-bot challenge is a block, not an outage (Cloudflare
// serves challenges as 503).
export const SITE_NOT_FOUND_MESSAGE = 'SITE_NOT_FOUND: the page returned 404/410';
export const SITE_DOWN_MESSAGE = 'SITE_DOWN: the site returned a server error';

export function pageStatusFailure(
  result: Pick<ScrapeResult, 'statusCode' | 'markdown' | 'html'>,
): string | null {
  const status = result.statusCode;
  if (status == null) return null;
  if (status === 404 || status === 410) return SITE_NOT_FOUND_MESSAGE;
  if (status >= 500 && !CHALLENGE_MARKERS.test(`${result.markdown ?? ''}\n${result.html ?? ''}`)) {
    return SITE_DOWN_MESSAGE;
  }
  return null;
}

/** Throws the tagged error when the page itself answered with an error status. */
function assertPageAnswered(result: ScrapeResult): ScrapeResult {
  const failure = pageStatusFailure(result);
  if (failure) throw new Error(failure);
  return result;
}

// ─── Sites we cannot read ────────────────────────────────────
//
// Two kinds of permanent refusal, both pointed at screenshot upload:
//   • SITE_UNSUPPORTED — Firecrawl keeps its own list of sites it will not
//     scrape (e.g. aa.com) and rejects them instantly, whatever the options.
//   • SITE_BLOCKED — the site itself refuses automated visitors (HTTP 403 or
//     an anti-bot challenge), even after the enhanced-proxy retry.
// The SDK puts Firecrawl's response text on `message` and the HTTP status on
// `status`; the wording is not a stable API, so both are checked.
export const SITE_UNSUPPORTED_MESSAGE =
  'SITE_UNSUPPORTED: the scraping provider does not support this site';
export const SITE_BLOCKED_MESSAGE =
  'SITE_BLOCKED: automated access was blocked by an anti-bot challenge';

const UNSUPPORTED_SITE_PATTERN =
  /\bnot\s+(?:currently\s+)?supported\b|no longer supported|(?:do|does)\s+not\s+support\s+this\s+(?:site|website|domain|url)/i;
const ACCESS_REFUSED_PATTERN = /\b403\b|forbidden|blocked|access denied|captcha|challenge/i;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** HTTP status the Firecrawl SDK attached to an error, if any. */
export function scrapeErrorStatus(err: unknown): number | null {
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : null;
}

export function isUnsupportedSiteError(err: unknown): boolean {
  return UNSUPPORTED_SITE_PATTERN.test(errorMessage(err));
}

// 4xx statuses that describe OUR request or Firecrawl account (bad key,
// out of credits, timeout, rate limit) rather than the target website.
const ACCOUNT_OR_REQUEST_STATUSES = new Set([400, 401, 402, 408, 429]);

/**
 * The target site (or Firecrawl's policy for it) refused us: an HTTP 4xx that
 * is not about our own account, or refusal wording in the response.
 */
export function isAccessRefusedError(err: unknown): boolean {
  const status = scrapeErrorStatus(err);
  if (status != null && status >= 400 && status < 500 && !ACCOUNT_OR_REQUEST_STATUSES.has(status)) {
    return true;
  }
  return ACCESS_REFUSED_PATTERN.test(errorMessage(err));
}

/** Converts a permanent refusal into its tagged error; anything else passes through. */
function classifyScrapeFailure(err: unknown): unknown {
  if (isUnsupportedSiteError(err)) return new Error(SITE_UNSUPPORTED_MESSAGE);
  if (isAccessRefusedError(err)) return new Error(SITE_BLOCKED_MESSAGE);
  return err;
}

/** Log-safe failure summary: allowlisted error type plus the numeric HTTP status. */
function scrapeFailureDetail(err: unknown): string {
  const status = scrapeErrorStatus(err);
  return `${safeDiagnosticErrorDetail(err)}${status != null ? ` status=${status}` : ''}`;
}

export async function scrapeUrl(
  url: string,
  opts?: { escalateBlocked?: boolean },
): Promise<ScrapeResult> {
  const escalateBlocked = opts?.escalateBlocked ?? true;
  // blockAds skips third-party trackers and speeds first paint. waitFor +
  // PREP_ACTIONS let web fonts/hero animations settle and dismiss cookie
  // banners and modal popups so the screenshot captures clean, styled content
  // instead of a blank frame or an overlay. No scroll actions — Firecrawl's
  // branding extractor runs on the full render tree regardless of scroll
  // position, so scrolling only added latency. screenshot uses a viewport
  // capture (not @fullPage): the hero area is the primary brand signal for
  // Gemini; full-page mode forces capture of every pixel of a very tall page.
  //
  // Retry cascade off the rich (actions + 1440×900 viewport) capture:
  //   • bot-block (403/429/challenge) → one stealth-proxy retry
  //   • timeout (JS-heavy site)       → fast markdown-only pass
  //   • anything else (e.g. a plan that gates executeJavascript) → retry once
  //     without actions, so we never regress below a plain screenshot.
  const primaryFormats: FormatOption[] = ['markdown', 'html', SCREENSHOT_FORMAT, 'branding'];

  // Rich capture: dismiss-overlay actions + a real desktop viewport. waitFor is
  // the pre-action settle; the settle script adds 2–15s and the dismiss step
  // ~0.6s. timeout covers the longest settle — still under the 120s
  // FIRECRAWL_BUDGET_MS in scrapeUrlSmart and the 290s worker watchdog.
  const richOpts = {
    formats: primaryFormats,
    waitFor: 1_000,
    timeout: 40_000 + SETTLE_MAX_MS + FULL_PAGE_SHOT_MS,
    actions: DESKTOP_CAPTURE_ACTIONS,
  };

  let result: ScrapeResult;
  let escalated = false;
  try {
    result = await scrapeUrlOnce(url, richOpts);
  } catch (err) {
    const msg = errorMessage(err);

    // Firecrawl refuses some sites outright (e.g. aa.com). This is a fixed
    // provider policy, not a transient failure, so retrying only burns time.
    if (isUnsupportedSiteError(err)) {
      console.warn(
        `[firecrawl] ${safeDiagnosticUrl(url)} is not supported by Firecrawl (${scrapeFailureDetail(err)}); not retrying.`,
      );
      throw new Error(SITE_UNSUPPORTED_MESSAGE);
    }

    // Hard bot-block (403/429/challenge surfaced as an error). Retry once on the
    // enhanced proxy — Firecrawl's strongest anti-bot path, better than stealth
    // on Cloudflare/DataDome. If it is still refused, tag it SITE_BLOCKED.
    if (isAccessRefusedError(err) || scrapeErrorStatus(err) === 429 || /\b429\b/.test(msg)) {
      if (!escalateBlocked) {
        // Economy run: no paid retry. Only a real refusal by the site is tagged
        // SITE_BLOCKED; a 429 is Firecrawl rate-limiting our account, so it stays
        // an ordinary failure (counted by the failure alert, retried later).
        console.warn(
          `[firecrawl] ${safeDiagnosticUrl(url)} refused or rate-limited (${scrapeFailureDetail(err)}); no proxy retry on economy runs.`,
        );
        throw classifyScrapeFailure(err);
      }
      console.warn(
        `[firecrawl] ${safeDiagnosticUrl(url)} looks bot-blocked (${scrapeFailureDetail(err)}); retrying with enhanced proxy.`,
      );
      try {
        result = await scrapeUrlOnce(url, { ...richOpts, timeout: 45_000 + SETTLE_MAX_MS + FULL_PAGE_SHOT_MS, proxy: 'enhanced' });
        escalated = true;
      } catch (enhancedErr) {
        console.warn(
          `[firecrawl] enhanced retry failed for ${safeDiagnosticUrl(url)}: ${scrapeFailureDetail(enhancedErr)}`,
        );
        throw classifyScrapeFailure(isAccessRefusedError(enhancedErr) ? enhancedErr : err);
      }
    } else if (/408|timed out|timeout/i.test(msg)) {
      // Timed out (often JS-heavy sites): drop screenshot/branding/actions and
      // grab text fast so Gemini still has something to work with.
      console.warn(`[firecrawl] Primary scrape timed out for ${safeDiagnosticUrl(url)}; retrying markdown-only.`);
      return assertPageAnswered(
        await scrapeUrlOnce(url, { formats: ['markdown', 'html'], waitFor: 0, timeout: 10_000 }),
      );
    } else {
      // Any other failure (e.g. a Firecrawl plan that gates executeJavascript) —
      // retry once WITHOUT actions so we never regress below a plain screenshot.
      console.warn(
        `[firecrawl] scrape with actions failed for ${safeDiagnosticUrl(url)} (${scrapeFailureDetail(err)}); retrying without actions.`,
      );
      let plain: ScrapeResult;
      try {
        plain = await scrapeUrlOnce(url, { formats: primaryFormats, waitFor: 1_500, timeout: 25_000 });
      } catch (plainErr) {
        console.warn(
          `[firecrawl] scrape without actions failed for ${safeDiagnosticUrl(url)}: ${scrapeFailureDetail(plainErr)}`,
        );
        throw classifyScrapeFailure(plainErr);
      }
      return assertPageAnswered(plain);
    }
  }

  assertPageAnswered(result);

  // Soft-block detection: challenge pages return HTTP 200 with challenge HTML /
  // thin content, so the catch above never sees them. Escalate once to the
  // enhanced proxy; if it's STILL blocked (or we already escalated), fail with a
  // SITE_BLOCKED tag so the worker can tell the user to upload a screenshot
  // instead of burning the extraction budget on a challenge page.
  if (looksBlocked(result)) {
    if (!escalated && escalateBlocked) {
      console.warn(
        `[firecrawl] ${safeDiagnosticUrl(url)} returned a soft-block/challenge page; retrying with enhanced proxy.`,
      );
      try {
        result = await scrapeUrlOnce(url, { ...richOpts, timeout: 45_000 + SETTLE_MAX_MS + FULL_PAGE_SHOT_MS, proxy: 'enhanced' });
      } catch (enhancedErr) {
        console.warn(
          `[firecrawl] enhanced soft-block retry failed for ${safeDiagnosticUrl(url)}: ${safeDiagnosticErrorDetail(enhancedErr)}`,
        );
        throw new Error(SITE_BLOCKED_MESSAGE);
      }
      assertPageAnswered(result);
    }
    if (looksBlocked(result)) {
      throw new Error(SITE_BLOCKED_MESSAGE);
    }
  }

  return result;
}

/** The actions for a screenshot-only capture with the chosen wait. */
export function screenshotActions(wait: ScreenshotWait): ActionOption[] {
  if (wait === 'standard') return PREP_ACTIONS;
  const settle: ActionOption =
    wait === 'settle'
      ? { type: 'executeJavascript', script: settleScript() }
      : { type: 'wait', milliseconds: screenshotWaitMaxMs(wait) };
  // Wait first, then dismiss: cookie banners and popups often appear late.
  return [
    settle,
    { type: 'press', key: 'Escape' },
    { type: 'executeJavascript', script: DISMISS_OVERLAYS },
    { type: 'wait', milliseconds: 600 },
  ];
}

/**
 * Minimal screenshot-only scrape. Used by the admin recapture action where
 * markdown/branding/html are not needed — skipping them cuts latency by ~50%
 * and avoids the branding extractor stalling on sites that block headless JS.
 * `wait` delays the capture for pages with a loader or entrance animation
 * (screenshot-wait.ts). Returns the short-lived Firecrawl screenshot URL, or
 * throws on failure.
 */
export async function scrapeScreenshot(url: string, wait: ScreenshotWait = 'standard'): Promise<string> {
  const extraMs = screenshotWaitMaxMs(wait);
  const doc = await withClientTimeout(
    () =>
      client().scrape(url, {
        formats: [SCREENSHOT_FORMAT],
        actions: screenshotActions(wait),
        waitFor: 1_000,
        timeout: 45_000 + extraMs,
        blockAds: true,
      }),
    55_000 + extraMs,
    `firecrawl screenshot(${url})`,
  );
  const shot = doc.screenshot;
  if (!shot) throw new Error('Firecrawl returned no screenshot URL');
  return shot;
}

/** Seconds after load at which captureFrames() takes each frame. */
export const FRAME_TIMES_S = [3, 6, 10, 15] as const;

export interface FrameCapture {
  /** Screenshot URLs in time order; the last is taken after the page measurement. */
  frames: string[];
  /** The page measured after the last frame, or null. */
  measured: PageMeasurement | null;
  html: string | null;
}

/**
 * One scrape that takes a screenshot at each of FRAME_TIMES_S (closing late
 * popups before each), then measures the page. The fallback for when a live
 * browser session (captureLive) can't be opened. Throws on failure.
 */
export async function captureFrames(url: string): Promise<FrameCapture> {
  const actions: ActionOption[] = [];
  let at = 0;
  for (const s of FRAME_TIMES_S) {
    actions.push(
      { type: 'wait', milliseconds: s * 1000 - at - 300 },
      { type: 'press', key: 'Escape' },
      { type: 'executeJavascript', script: DISMISS_OVERLAYS },
      { type: 'screenshot', viewport: { width: 1440, height: 900 }, quality: 80 },
    );
    at = s * 1000;
  }
  actions.push({ type: 'executeJavascript', script: MEASURE_PAGE_SCRIPT });
  const timeout = 50_000 + FRAME_TIMES_S[FRAME_TIMES_S.length - 1] * 1000;
  const t0 = Date.now();
  const doc: Document = await withClientTimeout(
    () =>
      client().scrape(url, {
        formats: ['html', SCREENSHOT_FORMAT],
        onlyMainContent: true,
        waitFor: 0,
        timeout,
        blockAds: true,
        maxAge: 0,
        actions,
      }),
    timeout + 8_000,
    `firecrawl frames(${url})`,
  );
  const shots = (doc as { actions?: { screenshots?: string[] } }).actions?.screenshots ?? [];
  const frames = [...shots, ...(doc.screenshot ? [doc.screenshot] : [])].filter((u) => typeof u === 'string' && u);
  perf('scrape.frames', frames.length ? 'ok' : 'err', Date.now() - t0, { frames: frames.length });
  if (frames.length === 0) throw new Error('Firecrawl returned no frames');
  return { frames, measured: readMeasurement(doc), html: doc.html ?? null };
}

/**
 * One live browser session that gets past age checks, popups and stuck
 * loaders, then takes frames and measures the page (live-capture.ts).
 * About 2 credits. Throws on failure.
 */
export async function captureLive(url: string, extraWaitMs = 0): Promise<LiveCapture> {
  const t0 = Date.now();
  try {
    const capture = await withClientTimeout(
      () => liveCapture(client(), url, extraWaitMs),
      LIVE_CAPTURE_MAX_MS + extraWaitMs,
      `firecrawl live capture(${url})`,
    );
    perf('scrape.live', 'ok', Date.now() - t0, {
      frames: capture.frames.length,
      gates: capture.gates.map((g) => g.kind).join(','),
      measured: Boolean(capture.measured),
    });
    return capture;
  } catch (err) {
    perf('scrape.live', 'err', Date.now() - t0, { error: safeDiagnosticErrorDetail(err) });
    throw err;
  }
}

/** Whether a Firecrawl key is configured, for callers that only use it as a fallback. */
export function firecrawlConfigured(): boolean {
  return Boolean(env.FIRECRAWL_API_KEY);
}

/**
 * The page's raw HTML as served, with no rendering wait or capture actions.
 * Used by discovery to read a listing page that refuses a plain fetch.
 */
export async function scrapeRawHtml(url: string): Promise<string> {
  const doc = await withClientTimeout(
    () =>
      client().scrape(url, {
        formats: ['rawHtml'],
        onlyMainContent: false,
        timeout: 30_000,
        blockAds: true,
      }),
    38_000,
    `firecrawl rawHtml(${url})`,
  );
  if (!doc.rawHtml) throw new Error('Firecrawl returned no HTML');
  return doc.rawHtml;
}

/**
 * The page's text as markdown, with no screenshot or capture actions
 * (1 credit). Used to backfill business profiles on existing bundles.
 */
export async function scrapeMarkdown(url: string): Promise<{ markdown: string; title: string | null; description: string | null }> {
  const doc = await withClientTimeout(
    () =>
      client().scrape(url, {
        formats: ['markdown'],
        onlyMainContent: false,
        timeout: 30_000,
        blockAds: true,
      }),
    38_000,
    `firecrawl markdown(${url})`,
  );
  if (!doc.markdown) throw new Error('Firecrawl returned no markdown');
  const meta = (doc.metadata ?? {}) as { title?: unknown; description?: unknown };
  return {
    markdown: doc.markdown,
    title: typeof meta.title === 'string' ? meta.title : null,
    description: typeof meta.description === 'string' ? meta.description : null,
  };
}

async function scrapeUrlOnce(
  url: string,
  opts: {
    formats: FormatOption[];
    waitFor: number;
    timeout: number;
    actions?: ActionOption[];
    proxy?: ScrapeOptions['proxy'];
  },
): Promise<ScrapeResult> {
  const scrapeOpts: ScrapeOptions = {
    // 'branding' requests Firecrawl's renderer-extracted design tokens
    // (colorScheme, primary/secondary/accent colors, semantic state colors,
    // font families/sizes/weights, spacing, component-level styling,
    // logo/favicon URLs, personality). Extracted from the live browser
    // renderer — higher fidelity than regex-based HTML parsing.
    formats: opts.formats,
    onlyMainContent: true,
    waitFor: opts.waitFor,
    timeout: opts.timeout,
    blockAds: true,
    // actions (overlay dismissal) run before formats are captured, so the
    // screenshot/branding reflect the cleaned, settled DOM.
    ...(opts.actions ? { actions: opts.actions } : {}),
    ...(opts.proxy ? { proxy: opts.proxy } : {}),
  };

  // Cap the local promise at server timeout + 8s grace. If Firecrawl's
  // server hangs past its own timeout, we reject with a "timed out" message
  // so the primary→fallback path in scrapeUrl() picks it up.
  //
  // v2: scrape() returns Document directly. Errors throw — there's no
  // `{ success: false }` envelope to inspect.
  const doc: Document = await withClientTimeout(
    () => client().scrape(url, scrapeOpts),
    opts.timeout + 8_000,
    `firecrawl scrape(${url})`,
  );

  const markdown = (doc.markdown ?? '').slice(0, MAX_MARKDOWN_CHARS);
  const html = doc.html ?? null;
  const metadata = doc.metadata ?? {};
  const branding = doc.branding ?? null;
  const measured = opts.actions ? readMeasurement(doc) : null;
  const actionShots = (doc as { actions?: { screenshots?: string[] } }).actions?.screenshots;
  const views = opts.actions ? fullPageView(actionShots) : [];

  const ogImageUrl = typeof metadata.ogImage === 'string' ? metadata.ogImage : null;
  const extractedLogo = extractBrandLogoUrl(html, url);

  // Logo priority: Firecrawl's renderer-extracted logo > our HTML head parsing > og:image.
  // A renderer logo that is an inline stroked UI icon (a "+", chevron or menu
  // glyph from the header) is skipped in favour of the next fallback.
  const brandLogoUrl = pickBrandLogoUrl(branding?.images?.logo, extractedLogo, ogImageUrl);

  return {
    url,
    title: String(metadata.title ?? metadata.ogTitle ?? '').trim(),
    description: String(metadata.description ?? metadata.ogDescription ?? '').trim(),
    markdown,
    html,
    screenshotUrl: doc.screenshot ?? null,
    ogImageUrl,
    brandLogoUrl,
    language: typeof metadata.language === 'string' ? metadata.language : null,
    statusCode: typeof metadata.statusCode === 'number' ? metadata.statusCode : null,
    finalUrl: typeof metadata.url === 'string' ? metadata.url : null,
    branding,
    measured,
    views,
  };
}

/** The measurement from the action returns, with one perf line either way. */
function readMeasurement(doc: Document): PageMeasurement | null {
  const actions = (doc as { actions?: { javascriptReturns?: Array<{ type?: string; value?: unknown }> } }).actions;
  const measured = parseMeasurement(actions?.javascriptReturns);
  if (measured) {
    perf('scrape.measure', 'ok', measured.ms ?? 0, {
      visible: measured.sampled?.visible,
      truncated: measured.sampled?.truncated,
      errors: measured.errors?.length ?? 0,
      chars: JSON.stringify(measured).length,
    });
  } else {
    perf('scrape.measure', 'skip', 0, { returns: actions?.javascriptReturns?.length ?? 0 });
  }
  return measured;
}
