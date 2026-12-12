/**
 * In-browser measurement of the rendered page.
 *
 * MEASURE_PAGE_SCRIPT runs inside Firecrawl's browser as an `executeJavascript`
 * action, after the overlay dismissal in PREP_ACTIONS, on the 1440×900 capture
 * we already pay for. It reads computed styles, the stylesheets (where the
 * browser lets us), the document head and a few text samples, and returns one
 * JSON string. Nothing here is interpreted: measure-analysis.ts turns the raw
 * numbers into design facts in Node, where it can be tested.
 *
 * Rules for the script text:
 *  - It is evaluated as an expression (Firecrawl's documented examples return
 *    a bare expression's value), so it is one arrow-function call that returns
 *    a string.
 *  - It is held in String.raw, so it must not contain a backtick or a dollar
 *    sign followed by an opening brace.
 *  - Every section is wrapped so one failure only loses that section, the whole
 *    body is wrapped so the action itself never throws, and sampling stops
 *    after BUDGET_MS.
 *  - The result is capped at MAX_CHARS by dropping the bulkiest lists first.
 */

export const MEASUREMENT_VERSION = 1;

/** Raw output of MEASURE_PAGE_SCRIPT. Every field is optional: sections fail independently. */
export interface PageMeasurement {
  v: number;
  ms?: number;
  errors?: string[];
  viewport?: { w: number; h: number; docH: number };
  sampled?: { elements: number; visible: number; truncated: boolean };
  /** Colour usage. Areas in CSS px²; text is weighted by characters. */
  colors?: Array<{ hex: string; bg: number; text: number; border: number; cta: number }>;
  pageBg?: string | null;
  colorScheme?: string | null;
  typography?: Array<{
    family: string;
    size: number;
    weight: number;
    lh: string;
    ls: string;
    tt: string;
    features: string;
    chars: number;
    roles: Record<string, number>;
  }>;
  fontsLoaded?: Array<{ family: string; weight: string; style: string }>;
  fontHosts?: string[];
  spacing?: Record<string, number>;
  maxWidths?: Record<string, number>;
  radius?: Record<string, Record<string, number>>;
  shadows?: Array<{ value: string; count: number }>;
  borders?: Record<string, number>;
  backdropBlur?: number;
  components?: {
    buttons?: Array<Record<string, string | number>>;
    inputs?: Array<Record<string, string | number>>;
    cards?: Array<Record<string, string | number>>;
  };
  motion?: {
    durations: Record<string, number>;
    easings: Record<string, number>;
    properties: Record<string, number>;
    animations: Record<string, number>;
    keyframes: string[];
    running: number;
  };
  css?: {
    sheets: number;
    blocked: number;
    rules: number;
    minWidths: Record<string, number>;
    maxWidths: Record<string, number>;
    containerQueries: number;
    reducedMotion: boolean;
    darkMedia: boolean;
    darkScope: boolean;
    hoverMedia: boolean;
    scrollTimeline: boolean;
    viewTransition: boolean;
    focusVisibleRules: number;
    outlineNoneRules: number;
    fluidType: number;
    /** State rules that match visible components outside overlays, strongest first per component × state.
     *  comp: which kind of element the rule matched; n: how many sampled elements it matched. */
    states: Array<{ sel: string; state: string; decl: Record<string, string>; comp?: string; n?: number }>;
    /** State rules found before matching, and how many matched a visible component. */
    stateRules?: { found: number; matched: number; candidates: number };
  };
  contrast?: Array<{ fg: string; bg: string; large: boolean; count: number; sample: string }>;
  targets?: { total: number; small: number };
  images?: { count: number; ratios: Record<string, number>; fits: Record<string, number>; rounded: number; filtered: number };
  icons?: { svg: number; stroked: number; filled: number; strokeWidths: Record<string, number>; sizes: Record<string, number> };
  libraries?: string[];
  structure?: {
    lang: string | null;
    landmarks: Record<string, number>;
    h1: number;
    headingSkips: number;
    imgs: number;
    imgsAlt: number;
    inputs: number;
    inputsLabelled: number;
  };
  head?: {
    themeColors: Array<{ content: string; media: string | null }>;
    manifest: string | null;
    icons: Array<{ rel: string; sizes: string | null; href: string }>;
    ogImage: string | null;
    twitterImage: string | null;
    siteName: string | null;
    org: { name?: string; logo?: string; slogan?: string; sameAs?: string[] } | null;
  };
  copy?: { headings: Array<{ level: number; text: string }>; ctas: string[]; nav: string[]; paragraphs: string[] };
  /** Page-level layout, compared between the desktop and phone-width passes. */
  layout?: {
    /** Visible links in the site header, and whether it shows a menu button. */
    navLinks: number;
    menuButton: boolean;
    /** First visible h1: font size and distance from the viewport's left edge, in px. */
    h1Size: number | null;
    h1Left: number | null;
    /** Median top padding of full-width page sections, in px. */
    sectionPad: number | null;
    /** Column counts of rows of repeated items (cards, features, logos), by frequency. */
    columns: Record<string, number>;
  };
}

/** Largest JSON string the script returns. */
export const MAX_MEASUREMENT_CHARS = 150_000;

export const MEASURE_PAGE_SCRIPT = String.raw`(() => { try {
  var T0 = performance.now();
  var BUDGET_MS = 3500;
  var MAX_ELEMENTS = 3000;
  var MAX_CHARS = 150000;
  var out = { v: 1, errors: [] };
  function safe(name, fn) {
    try { return fn(); } catch (e) { out.errors.push(name + ': ' + String((e && e.message) || e).slice(0, 120)); return null; }
  }
  function timeUp() { return performance.now() - T0 > BUDGET_MS; }
  function bump(map, key, n) { if (key === null || key === undefined || key === '') return; map[key] = (map[key] || 0) + (n === undefined ? 1 : n); }
  function px(v) { var n = parseFloat(v); return isFinite(n) ? n : 0; }
  function round(n, step) { return Math.round(n / step) * step; }
  function clean(t, max) { return String(t || '').replace(/\s+/g, ' ').trim().slice(0, max); }
  function top(map, n) {
    return Object.keys(map).sort(function (a, b) { return map[b] - map[a]; }).slice(0, n)
      .reduce(function (acc, k) { acc[k] = map[k]; return acc; }, {});
  }

  // Colour normalisation through a 1×1 canvas: works for rgb(), oklch(),
  // color() and named colours alike. Returns null for transparent.
  var canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  var ctx = canvas.getContext('2d', { willReadFrequently: true });
  var colorCache = new Map();
  function toHex(c) {
    if (!c || c === 'transparent' || c === 'rgba(0, 0, 0, 0)') return null;
    if (colorCache.has(c)) return colorCache.get(c);
    var res = null;
    try {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = '#000';
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, 1, 1);
      var d = ctx.getImageData(0, 0, 1, 1).data;
      if (d[3] >= 128) {
        res = '#' + [d[0], d[1], d[2]].map(function (x) { return x.toString(16).padStart(2, '0'); }).join('').toUpperCase();
      }
    } catch (e) { res = null; }
    colorCache.set(c, res);
    return res;
  }

  var vw = window.innerWidth;
  var vh = window.innerHeight;
  var docH = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
  out.viewport = { w: vw, h: vh, docH: docH };

  var pageBg = safe('pageBg', function () {
    return toHex(getComputedStyle(document.body).backgroundColor) || toHex(getComputedStyle(document.documentElement).backgroundColor) || '#FFFFFF';
  }) || '#FFFFFF';
  out.pageBg = pageBg;
  out.colorScheme = safe('colorScheme', function () { return getComputedStyle(document.documentElement).colorScheme || null; });

  var bgCache = new WeakMap();
  function effectiveBg(el) {
    var chain = [];
    var node = el;
    for (var i = 0; node && node.nodeType === 1 && i < 30; i++) {
      if (bgCache.has(node)) { var hit = bgCache.get(node); chain.forEach(function (n) { bgCache.set(n, hit); }); return hit; }
      chain.push(node);
      var hex = toHex(getComputedStyle(node).backgroundColor);
      if (hex) { chain.forEach(function (n) { bgCache.set(n, hex); }); return hex; }
      node = node.parentElement;
    }
    chain.forEach(function (n) { bgCache.set(n, pageBg); });
    return pageBg;
  }

  function directText(el) {
    var t = '';
    for (var n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 3) t += n.nodeValue;
    return t.replace(/\s+/g, ' ').trim();
  }

  var INPUT_TYPES = /^(text|email|search|password|tel|url|number|)$/i;
  function roleOf(el, cs, rect) {
    var tag = el.tagName;
    var role = el.getAttribute('role');
    if (tag === 'BUTTON' || role === 'button' || (tag === 'INPUT' && /^(submit|button)$/i.test(el.type))) return 'button';
    if ((tag === 'INPUT' && INPUT_TYPES.test(el.type || '')) || tag === 'TEXTAREA' || tag === 'SELECT') return 'input';
    if (tag === 'A') {
      var hasBox = toHex(cs.backgroundColor) || (px(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none');
      if (hasBox && px(cs.paddingLeft) >= 8 && rect.height >= 28 && rect.height <= 72) return 'button';
      return 'link';
    }
    if (tag === 'IMG' || tag === 'PICTURE' || tag === 'VIDEO') {
      return (cs.borderTopLeftRadius === '50%' || px(cs.borderTopLeftRadius) >= rect.width / 2 - 1) && rect.width <= 96 ? 'avatar' : 'image';
    }
    var boxed = toHex(cs.backgroundColor) || (px(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none') || cs.boxShadow !== 'none';
    if (boxed && rect.height <= 32 && rect.width <= 180 && directText(el)) return 'badge';
    if (boxed && rect.width >= 160 && rect.height >= 100 && el.children.length >= 2) return 'card';
    return null;
  }

  var colors = {};
  function colorEntry(hex) { return colors[hex] || (colors[hex] = { hex: hex, bg: 0, text: 0, border: 0, cta: 0 }); }
  var typo = {};
  var spacing = {};
  var maxWidths = {};
  var radius = {};
  var shadows = {};
  var borders = {};
  var contrast = {};
  var buttons = {};
  var inputs = {};
  var cards = {};
  var motion = { durations: {}, easings: {}, properties: {}, animations: {} };
  var images = { count: 0, ratios: {}, fits: {}, rounded: 0, filtered: 0 };
  var targets = { total: 0, small: 0 };
  var backdropBlur = 0;
  var visible = 0;

  // Interactive elements the CSS state rules are matched against. Elements in
  // consent banners, chat widgets and modals are left out: their buttons are
  // third-party chrome, not the brand's components.
  var OVERLAY_NAME = /cookie|consent|gdpr|onetrust|ot-sdk|cookiebot|cybot|didomi|usercentrics|osano|trustarc|truste|qc-cmp|klaro|termly|iubenda|intercom|drift-|crisp|zendesk|zEWidget|livechat|chat-widget|tawk|freshchat|olark|helpscout|hubspot-messages/i;
  var overlayCache = new WeakMap();
  function inOverlay(el) {
    var node = el;
    var seen = [];
    for (var i = 0; node && node.nodeType === 1 && node !== document.body && i < 25; i++) {
      if (overlayCache.has(node)) { var hit = overlayCache.get(node); seen.forEach(function (n) { overlayCache.set(n, hit); }); return hit; }
      seen.push(node);
      var name = (node.id || '') + ' ' + (typeof node.className === 'string' ? node.className : '');
      var role = node.getAttribute('role');
      var over = OVERLAY_NAME.test(name) || role === 'dialog' || role === 'alertdialog' || node.getAttribute('aria-modal') === 'true';
      if (!over) {
        var ncs = getComputedStyle(node);
        if (ncs.position === 'fixed') {
          // A fixed bar at the top is the site header; anything else fixed
          // (bottom bars, corner launchers, centred panels) is an overlay.
          var nr = node.getBoundingClientRect();
          var header = /^(HEADER|NAV)$/.test(node.tagName) || role === 'banner' || role === 'navigation' || (nr.top <= 4 && nr.height <= 160);
          if (!header) over = true;
        }
      }
      if (over) { seen.forEach(function (n) { overlayCache.set(n, true); }); return true; }
      node = node.parentElement;
    }
    seen.forEach(function (n) { overlayCache.set(n, false); });
    return false;
  }
  var candidates = [];
  var linkCandidates = 0;

  var all = document.body ? document.body.getElementsByTagName('*') : [];
  // Large pages are sampled evenly from top to bottom, not just the first
  // MAX_ELEMENTS, so lower sections and the footer are represented too.
  var stride = Math.max(1, Math.ceil(all.length / MAX_ELEMENTS));
  var truncated = stride > 1;
  safe('elements', function () {
    for (var i = 0, n = 0; i < all.length; i += stride, n++) {
      if (n % 200 === 0 && timeUp()) { truncated = true; break; }
      var el = all[i];
      if (el.closest && el.closest('svg') && el.tagName.toLowerCase() !== 'svg') continue;
      if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|META|LINK|BR)$/.test(el.tagName)) continue;
      var rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) continue;
      var cs = getComputedStyle(el);
      // Opacity is not checked: entrance and scroll-reveal animations hold
      // real content at opacity 0, and its styles still describe the design.
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      visible++;
      var area = Math.min(rect.width, vw) * Math.min(rect.height, docH);
      var role = roleOf(el, cs, rect);
      var overlay = (role === 'button' || role === 'input' || role === 'link') && inOverlay(el);
      if (!overlay && (role === 'button' || role === 'input') && candidates.length < 200) candidates.push({ el: el, role: role });
      else if (!overlay && role === 'link' && linkCandidates < 80) { candidates.push({ el: el, role: role }); linkCandidates++; }

      var bg = toHex(cs.backgroundColor);
      if (bg) {
        var ce = colorEntry(bg);
        ce.bg += area;
        if (role === 'button') ce.cta += 1;
      }
      if (px(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none') {
        var bc = toHex(cs.borderTopColor);
        if (bc) colorEntry(bc).border += 1;
        bump(borders, round(px(cs.borderTopWidth), 0.5) + 'px');
      }

      var text = directText(el);
      if (text) {
        var fg = toHex(cs.color);
        var size = round(px(cs.fontSize), 0.5);
        var weight = parseInt(cs.fontWeight, 10) || 400;
        if (fg) {
          colorEntry(fg).text += text.length;
          var ebg = effectiveBg(el);
          var large = size >= 24 || (size >= 18.5 && weight >= 700);
          var ck = fg + '|' + ebg + '|' + (large ? 1 : 0);
          var cp = contrast[ck] || (contrast[ck] = { fg: fg, bg: ebg, large: large, count: 0, sample: clean(text, 40) });
          cp.count += text.length;
        }
        var family = cs.fontFamily.split(',')[0].replace(/["']/g, '').trim();
        var tk = [family, size, weight, cs.lineHeight, cs.letterSpacing, cs.textTransform, cs.fontFeatureSettings].join('|');
        var t = typo[tk] || (typo[tk] = {
          family: family, size: size, weight: weight, lh: cs.lineHeight, ls: cs.letterSpacing, tt: cs.textTransform,
          features: cs.fontFeatureSettings === 'normal' ? '' : cs.fontFeatureSettings, chars: 0, roles: {}
        });
        t.chars += text.length;
        var tagRole = /^H[1-6]$/.test(el.tagName) ? el.tagName.toLowerCase()
          : role === 'button' ? 'button' : role === 'link' ? 'link'
          : el.tagName === 'LABEL' ? 'label' : el.closest('nav') ? 'nav'
          : /^(CODE|PRE|KBD)$/.test(el.tagName) ? 'code' : /^(SMALL|FIGCAPTION)$/.test(el.tagName) ? 'small' : 'body';
        bump(t.roles, tagRole);
      }

      ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'marginTop', 'marginBottom', 'rowGap', 'columnGap'].forEach(function (p) {
        var v = px(cs[p]);
        if (v > 0 && v <= 256) bump(spacing, String(round(v, 0.5)));
      });
      if (/px$/.test(cs.maxWidth) && rect.width >= 600) bump(maxWidths, cs.maxWidth);

      var r = cs.borderTopLeftRadius;
      if (role && r && r !== '0px') {
        var rk = r === '50%' || px(r) >= Math.min(rect.width, rect.height) / 2 - 1 ? 'full' : round(px(r), 0.5) + 'px';
        bump(radius[role] || (radius[role] = {}), rk);
      }
      if (cs.boxShadow && cs.boxShadow !== 'none') bump(shadows, cs.boxShadow.slice(0, 200));
      if (cs.backdropFilter && cs.backdropFilter !== 'none') backdropBlur++;

      var durs = cs.transitionDuration.split(',');
      var props = cs.transitionProperty.split(',');
      var eases = cs.transitionTimingFunction.split(/,(?![^(]*\))/);
      durs.forEach(function (d, j) {
        var ms = parseFloat(d) * (/ms$/.test(d.trim()) ? 1 : 1000);
        if (ms > 0) {
          bump(motion.durations, String(Math.round(ms)));
          bump(motion.properties, (props[j] || props[0] || '').trim());
          bump(motion.easings, (eases[j] || eases[0] || '').trim());
        }
      });
      if (cs.animationName && cs.animationName !== 'none') bump(motion.animations, cs.animationName.split(',')[0].trim());

      if (role === 'button' && text && !overlay) {
        var bsig = { bg: bg || 'transparent', color: toHex(cs.color) || '', border: px(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none' ? round(px(cs.borderTopWidth), 0.5) + 'px ' + (toHex(cs.borderTopColor) || '') : 'none',
          radius: cs.borderTopLeftRadius, padY: cs.paddingTop, padX: cs.paddingLeft, height: Math.round(rect.height), fontSize: cs.fontSize, fontWeight: cs.fontWeight,
          family: cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(), transform: cs.textTransform, shadow: cs.boxShadow === 'none' ? 'none' : cs.boxShadow.slice(0, 120) };
        var bk = JSON.stringify(bsig);
        (buttons[bk] || (buttons[bk] = Object.assign({ count: 0, sample: clean(text, 30) }, bsig))).count++;
      }
      if (role === 'input' && !overlay) {
        var isig = { bg: bg || 'transparent', color: toHex(cs.color) || '', border: cs.borderTopWidth + ' ' + (toHex(cs.borderTopColor) || ''), radius: cs.borderTopLeftRadius,
          padY: cs.paddingTop, padX: cs.paddingLeft, height: Math.round(rect.height), fontSize: cs.fontSize };
        var ik = JSON.stringify(isig);
        (inputs[ik] || (inputs[ik] = Object.assign({ count: 0 }, isig))).count++;
      }
      if (role === 'card') {
        var csig = { bg: bg || 'transparent', border: px(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none' ? cs.borderTopWidth + ' ' + (toHex(cs.borderTopColor) || '') : 'none',
          radius: cs.borderTopLeftRadius, shadow: cs.boxShadow === 'none' ? 'none' : cs.boxShadow.slice(0, 120), pad: cs.paddingTop + ' ' + cs.paddingLeft };
        var kk = JSON.stringify(csig);
        (cards[kk] || (cards[kk] = Object.assign({ count: 0 }, csig))).count++;
      }
      if (role === 'image' || role === 'avatar') {
        images.count++;
        if (rect.height > 0) bump(images.ratios, String(Math.round((rect.width / rect.height) * 4) / 4));
        bump(images.fits, cs.objectFit);
        if (px(cs.borderTopLeftRadius) > 0 || cs.borderTopLeftRadius === '50%') images.rounded++;
        if (cs.filter && cs.filter !== 'none') images.filtered++;
      }
      if (/^(A|BUTTON|INPUT|SELECT|TEXTAREA)$/.test(el.tagName) || el.getAttribute('role') === 'button') {
        targets.total++;
        if (rect.width < 24 || rect.height < 24) targets.small++;
      }
    }
  });
  out.sampled = { elements: all.length, visible: visible, truncated: truncated };
  // The page background sits on body/html, which the walk above skips.
  colorEntry(pageBg).bg += vw * docH;

  out.colors = Object.keys(colors).map(function (k) { return colors[k]; }).map(function (c) {
    return { hex: c.hex, bg: Math.round(c.bg), text: c.text, border: c.border, cta: c.cta };
  }).sort(function (a, b) { return (b.bg + b.text * 200 + b.border * 500) - (a.bg + a.text * 200 + a.border * 500); }).slice(0, 40);
  out.typography = Object.keys(typo).map(function (k) { return typo[k]; }).sort(function (a, b) { return b.chars - a.chars; }).slice(0, 30);
  out.spacing = top(spacing, 40);
  out.maxWidths = top(maxWidths, 8);
  out.radius = radius;
  out.shadows = Object.keys(shadows).map(function (k) { return { value: k, count: shadows[k] }; }).sort(function (a, b) { return b.count - a.count; }).slice(0, 12);
  out.borders = top(borders, 6);
  out.backdropBlur = backdropBlur;
  function topSigs(map, n) { return Object.keys(map).map(function (k) { return map[k]; }).sort(function (a, b) { return b.count - a.count; }).slice(0, n); }
  out.components = { buttons: topSigs(buttons, 8), inputs: topSigs(inputs, 4), cards: topSigs(cards, 4) };
  out.contrast = Object.keys(contrast).map(function (k) { return contrast[k]; }).sort(function (a, b) { return b.count - a.count; }).slice(0, 30);
  out.targets = targets;
  out.images = images;

  safe('motion', function () {
    out.motion = {
      durations: top(motion.durations, 10), easings: top(motion.easings, 10), properties: top(motion.properties, 10),
      animations: top(motion.animations, 10), keyframes: [],
      running: document.getAnimations ? document.getAnimations().length : 0
    };
  });

  safe('css', function () {
    var css = { sheets: 0, blocked: 0, rules: 0, minWidths: {}, maxWidths: {}, containerQueries: 0, reducedMotion: false, darkMedia: false,
      darkScope: false, hoverMedia: false, scrollTimeline: false, viewTransition: false, focusVisibleRules: 0, outlineNoneRules: 0, fluidType: 0, states: [] };
    var keyframes = {};
    var fontHosts = {};
    var STATE = /:(hover|focus-visible|focus|active|disabled)\b|\[aria-(?:expanded|selected|pressed|current|disabled)/;
    var STATE_PROPS = ['color', 'background-color', 'background', 'border-color', 'border-width', 'box-shadow', 'outline', 'outline-color', 'outline-offset', 'transform', 'opacity', 'text-decoration', 'text-decoration-line', 'filter', 'cursor', 'pointer-events'];
    var rawStates = [];
    // A state rule describes a component only if its selector, minus the
    // state, matches a visible interactive element outside any overlay. The
    // strongest rules (most matched elements) win within each component ×
    // state bucket, so the stylesheet's order no longer decides.
    function baseSelector(part) {
      return part
        .replace(/::[a-z-]+(\([^)]*\))?/gi, '')
        .replace(/:(before|after|first-line|first-letter|placeholder)\b/gi, '')
        .replace(/:(hover|focus-visible|focus-within|focus|active|disabled|enabled)\b/gi, '')
        .replace(/\[aria-(?:expanded|selected|pressed|current|disabled)(?:[~|^$*]?=[^\]]*)?\]/gi, '')
        .replace(/[\s>+~]+$/, '')
        .trim();
    }
    function matchStates(raw) {
      var buckets = {};
      var matched = 0;
      for (var i = 0; i < raw.length; i++) {
        if (i % 100 === 0 && performance.now() - T0 > BUDGET_MS + 1500) break;
        var base = baseSelector(raw[i].sel);
        if (!base || base === '*') continue;
        var byRole = {};
        var hits = 0;
        for (var c = 0; c < candidates.length; c++) {
          var ok = false;
          try { ok = candidates[c].el.matches(base); } catch (e) { break; }
          if (ok) { bump(byRole, candidates[c].role); hits++; }
        }
        if (!hits) continue;
        matched++;
        var comp = Object.keys(byRole).sort(function (a, b) { return byRole[b] - byRole[a]; })[0];
        var key = comp + '|' + raw[i].state;
        var list = buckets[key] || (buckets[key] = []);
        var sig = JSON.stringify(raw[i].decl);
        var dup = list.filter(function (x) { return x.sig === sig; })[0];
        if (dup) { if (hits > dup.n) { dup.n = hits; dup.sel = raw[i].sel.slice(0, 90); } continue; }
        list.push({ sel: raw[i].sel.slice(0, 90), state: raw[i].state, decl: raw[i].decl, comp: comp, n: hits, sig: sig });
      }
      var ORDER = ['button', 'input', 'link'];
      var STATES = ['hover', 'focus-visible', 'focus', 'active', 'disabled', 'aria'];
      var keys = Object.keys(buckets).sort(function (a, b) {
        var pa = a.split('|'), pb = b.split('|');
        return (ORDER.indexOf(pa[0]) - ORDER.indexOf(pb[0])) || (STATES.indexOf(pa[1]) - STATES.indexOf(pb[1]));
      });
      var res = [];
      keys.forEach(function (k) {
        buckets[k].sort(function (a, b) { return b.n - a.n; }).slice(0, 3).forEach(function (s) {
          res.push({ sel: s.sel, state: s.state, decl: s.decl, comp: s.comp, n: s.n });
        });
      });
      res.matched = matched;
      return res;
    }
    function toPx(v, unit) { var n = parseFloat(v); return unit === 'em' || unit === 'rem' ? n * 16 : n; }
    function walk(rules, depth) {
      if (!rules || depth > 6) return;
      for (var i = 0; i < rules.length; i++) {
        if (css.rules++ > 20000 || timeUp()) return;
        var r = rules[i];
        var ctor = r.constructor && r.constructor.name;
        if (r.media && r.cssRules) {
          var cond = r.media.mediaText || '';
          var m;
          var reMin = /min-width:\s*([\d.]+)(px|em|rem)/g;
          while ((m = reMin.exec(cond))) bump(css.minWidths, String(Math.round(toPx(m[1], m[2]))));
          var reMax = /max-width:\s*([\d.]+)(px|em|rem)/g;
          while ((m = reMax.exec(cond))) bump(css.maxWidths, String(Math.round(toPx(m[1], m[2]))));
          if (/prefers-reduced-motion/.test(cond)) css.reducedMotion = true;
          if (/prefers-color-scheme:\s*dark/.test(cond)) css.darkMedia = true;
          if (/\(hover/.test(cond)) css.hoverMedia = true;
          walk(r.cssRules, depth + 1);
        } else if (ctor === 'CSSContainerRule') {
          css.containerQueries++;
          walk(r.cssRules, depth + 1);
        } else if (ctor === 'CSSKeyframesRule') {
          keyframes[r.name] = true;
        } else if (ctor === 'CSSFontFaceRule') {
          var src = r.style.getPropertyValue('src') || '';
          var hm = /url\(["']?(https?:)?\/\/([^/"')]+)/.exec(src);
          bump(fontHosts, hm ? hm[2] : 'self-hosted');
        } else if (r.selectorText !== undefined && r.style) {
          var sel = r.selectorText;
          var text = r.style.cssText || '';
          if (/animation-timeline/.test(text)) css.scrollTimeline = true;
          if (/view-transition/.test(sel)) css.viewTransition = true;
          if (/font-size:\s*clamp\(|font-size:[^;]*\d+(\.\d+)?vw/.test(text)) css.fluidType++;
          if (/(^|,|\s)(\.dark|\[data-theme=["']?dark|\[data-mode=["']?dark|\.theme-dark|\[data-color-mode=["']?dark)/.test(sel) && /--/.test(text)) css.darkScope = true;
          if (/:focus-visible/.test(sel)) css.focusVisibleRules++;
          if (/:focus\b/.test(sel) && /outline:\s*(none|0)(\s|;|$)/.test(text) && !/box-shadow|border/.test(text)) css.outlineNoneRules++;
          if (STATE.test(sel) && rawStates.length < 1500) {
            var decl = null;
            STATE_PROPS.forEach(function (p) { var v = r.style.getPropertyValue(p); if (v) (decl || (decl = {}))[p] = v.slice(0, 80); });
            if (decl) {
              sel.split(/,(?![^(]*\))/).forEach(function (part) {
                part = part.trim();
                // Only states on the element itself: ".card:hover .icon" is a
                // parent hover, not the icon's own state.
                var last = part.split(/\s*[>+~]\s*|\s+(?![^(\[]*[)\]])/).pop() || '';
                var sm = STATE.exec(last);
                if (sm) rawStates.push({ sel: part, state: sm[1] || 'aria', decl: decl });
              });
            }
          }
          if (r.cssRules && r.cssRules.length) walk(r.cssRules, depth + 1);
        } else if (r.cssRules) {
          walk(r.cssRules, depth + 1);
        }
      }
    }
    for (var s = 0; s < document.styleSheets.length; s++) {
      css.sheets++;
      var sheet = document.styleSheets[s];
      var rules = null;
      try { rules = sheet.cssRules; } catch (e) { css.blocked++; continue; }
      walk(rules, 0);
      if (timeUp()) break;
    }
    css.states = matchStates(rawStates);
    css.stateRules = { found: rawStates.length, matched: css.states.matched, candidates: candidates.length };
    delete css.states.matched;
    css.minWidths = top(css.minWidths, 10);
    css.maxWidths = top(css.maxWidths, 10);
    out.css = css;
    out.fontHosts = Object.keys(fontHosts);
    if (out.motion) out.motion.keyframes = Object.keys(keyframes).slice(0, 20);
  });

  safe('layout', function () {
    function shown(el) {
      var r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return false;
      var s = getComputedStyle(el);
      return s.display !== 'none' && s.visibility !== 'hidden';
    }
    var header = document.querySelector('header, [role="banner"]') || document.querySelector('nav');
    var navLinks = 0;
    var menuButton = false;
    if (header) {
      Array.prototype.forEach.call(header.querySelectorAll('a[href]'), function (a) { if (shown(a)) navLinks++; });
      Array.prototype.forEach.call(header.querySelectorAll('button, [role="button"], a'), function (b) {
        if (menuButton || !shown(b)) return;
        var label = (b.getAttribute('aria-label') || '') + ' ' + (b.textContent || '') + ' ' + (typeof b.className === 'string' ? b.className : '');
        if (b.hasAttribute('aria-expanded') && /menu|nav|burger|toggle/i.test(label)) menuButton = true;
        else if (/\b(menu|hamburger|burger|open navigation|toggle navigation|mobile-nav|nav-toggle)\b/i.test(label) && b.getBoundingClientRect().width <= 64) menuButton = true;
      });
    }
    var h1 = Array.prototype.filter.call(document.querySelectorAll('h1'), shown)[0] || null;
    var pads = [];
    var blocks = document.querySelectorAll('body > *, main > *, body > * > section, main > * > section, section');
    for (var i = 0; i < blocks.length && pads.length < 40; i++) {
      var b = blocks[i];
      var br = b.getBoundingClientRect();
      if (br.width < vw * 0.95 || br.height < 150) continue;
      var pt = px(getComputedStyle(b).paddingTop);
      if (!pt && b.firstElementChild) pt = px(getComputedStyle(b.firstElementChild).paddingTop);
      if (pt > 0 && pt <= 320) pads.push(pt);
    }
    pads.sort(function (a, b) { return a - b; });
    var columns = {};
    var boxes = document.body ? document.body.getElementsByTagName('*') : [];
    for (var j = 0, seenRows = 0; j < boxes.length && seenRows < 400; j++) {
      var c = boxes[j];
      var kids = c.children;
      if (kids.length < 2 || kids.length > 24) continue;
      var d = getComputedStyle(c).display;
      if (!/grid|flex/.test(d)) continue;
      var cr = c.getBoundingClientRect();
      if (cr.width < vw * 0.5 || cr.height < 40) continue;
      seenRows++;
      var firstTop = null;
      var row = [];
      for (var k = 0; k < kids.length; k++) {
        var kr = kids[k].getBoundingClientRect();
        if (kr.width < 1 || kr.height < 1) continue;
        if (firstTop === null) firstTop = kr.top;
        if (Math.abs(kr.top - firstTop) <= 4) row.push(kr.width);
      }
      if (row.length === 0) continue;
      var visibleKids = 0;
      for (var q = 0; q < kids.length; q++) { var qr = kids[q].getBoundingClientRect(); if (qr.width >= 1 && qr.height >= 1) visibleKids++; }
      // Only rows of similar items: at least two visible children and widths
      // within 25% of each other. One per row means the items stack.
      if (visibleKids < 2) continue;
      var wmax = Math.max.apply(null, row), wmin = Math.min.apply(null, row);
      if (row.length >= 2 && (wmin < 80 || wmax / wmin > 1.25)) continue;
      if (row.length === 1 && row[0] < cr.width * 0.8) continue;
      bump(columns, String(row.length));
    }
    out.layout = {
      navLinks: navLinks,
      menuButton: menuButton,
      h1Size: h1 ? round(px(getComputedStyle(h1).fontSize), 0.5) : null,
      h1Left: h1 ? Math.round(h1.getBoundingClientRect().left) : null,
      sectionPad: pads.length ? pads[Math.floor(pads.length / 2)] : null,
      columns: top(columns, 6)
    };
  });

  safe('fonts', function () {
    var seen = {};
    var list = [];
    document.fonts.forEach(function (f) {
      if (f.status !== 'loaded') return;
      var k = f.family + '|' + f.weight + '|' + f.style;
      if (seen[k] || list.length >= 30) return;
      seen[k] = true;
      list.push({ family: f.family.replace(/["']/g, ''), weight: f.weight, style: f.style });
    });
    out.fontsLoaded = list;
  });

  safe('icons', function () {
    var icons = { svg: 0, stroked: 0, filled: 0, strokeWidths: {}, sizes: {} };
    var svgs = document.querySelectorAll('svg');
    for (var i = 0; i < svgs.length && i < 400; i++) {
      var r = svgs[i].getBoundingClientRect();
      if (r.width < 8 || r.width > 64 || r.height < 8 || r.height > 64) continue;
      icons.svg++;
      bump(icons.sizes, String(Math.round(r.width)));
      var fill = svgs[i].getAttribute('fill');
      var stroke = svgs[i].getAttribute('stroke');
      if (fill === 'none' && stroke) {
        icons.stroked++;
        bump(icons.strokeWidths, svgs[i].getAttribute('stroke-width') || '1');
      } else {
        icons.filled++;
      }
    }
    icons.sizes = top(icons.sizes, 5);
    out.icons = icons;
  });

  safe('libraries', function () {
    var w = window;
    var html = document.documentElement;
    var scripts = Array.prototype.map.call(document.scripts, function (s) { return s.src || ''; }).join(' ');
    var cls = Array.prototype.slice.call(document.querySelectorAll('[class]'), 0, 1500).map(function (e) { return typeof e.className === 'string' ? e.className : ''; }).join(' ');
    var rootStyle = getComputedStyle(html);
    var libs = [];
    function has(name, cond) { if (cond) libs.push(name); }
    has('gsap', w.gsap || document.querySelector('.pin-spacer'));
    has('gsap-scrolltrigger', w.ScrollTrigger);
    has('framer-site', document.querySelector('[data-framer-name],[data-framer-component-type]'));
    has('framer-motion', /framer-motion|motion\/react/.test(scripts));
    has('webflow', html.hasAttribute('data-wf-page') || /webflow/.test(scripts));
    has('lenis', /\blenis\b/.test(html.className));
    has('locomotive-scroll', document.querySelector('[data-scroll-container]') || /has-scroll-smooth/.test(html.className));
    has('aos', w.AOS || document.querySelector('[data-aos]'));
    has('lottie', w.lottie || document.querySelector('lottie-player,dotlottie-player,dotlottie-wc'));
    has('rive', /rive/.test(scripts) || document.querySelector('canvas[class*="rive" i]'));
    has('three', w.THREE || w.__THREE__);
    has('spline', document.querySelector('spline-viewer'));
    has('barba', w.barba || document.querySelector('[data-barba]'));
    has('swiper', document.querySelector('.swiper'));
    has('mui', /\bMui[A-Z]/.test(cls));
    has('chakra', rootStyle.getPropertyValue('--chakra-colors-gray-100') !== '');
    has('bootstrap', rootStyle.getPropertyValue('--bs-body-bg') !== '');
    has('radix', document.querySelector('[data-radix-collection-item],[data-radix-popper-content-wrapper]') || rootStyle.getPropertyValue('--gray-1') !== '');
    has('material-web', rootStyle.getPropertyValue('--md-sys-color-primary') !== '');
    has('tailwind', /--tw-/.test(Array.prototype.slice.call(document.querySelectorAll('[style]'), 0, 50).map(function (e) { return e.getAttribute('style'); }).join(' ')) || / (?:flex|grid) .*\b(?:px|py|mt|mb|gap)-\d/.test(' ' + cls));
    has('shadcn', rootStyle.getPropertyValue('--radius') !== '' && /^\s*[\d.]+ [\d.]+% [\d.]+%/.test(rootStyle.getPropertyValue('--primary')));
    has('icons:lucide', document.querySelector('svg.lucide,[class*="lucide-"]'));
    has('icons:phosphor', /\bph(-\w+)? /.test(cls + ' ') || document.querySelector('[class*="ph-"]'));
    has('icons:material-symbols', /material-(symbols|icons)/.test(cls));
    has('icons:font-awesome', /\bfa-[a-z]|svg-inline--fa/.test(cls));
    has('icons:tabler', /tabler-icon/.test(cls));
    has('icons:heroicons', /heroicon/.test(cls));
    has('webgl-canvas', Array.prototype.some.call(document.querySelectorAll('canvas'), function (c) { var r = c.getBoundingClientRect(); return r.width > 400 && r.height > 300; }));
    out.libraries = libs;
  });

  safe('structure', function () {
    var q = function (s) { return document.querySelectorAll(s).length; };
    var levels = Array.prototype.map.call(document.querySelectorAll('h1,h2,h3,h4,h5,h6'), function (h) { return parseInt(h.tagName[1], 10); });
    var skips = 0;
    for (var i = 1; i < levels.length; i++) if (levels[i] > levels[i - 1] + 1) skips++;
    var imgs = document.querySelectorAll('img');
    var withAlt = Array.prototype.filter.call(imgs, function (i) { return i.hasAttribute('alt'); }).length;
    var fields = document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]),select,textarea');
    var labelled = Array.prototype.filter.call(fields, function (f) {
      return f.getAttribute('aria-label') || f.getAttribute('aria-labelledby') || f.closest('label') || (f.id && document.querySelector('label[for="' + CSS.escape(f.id) + '"]'));
    }).length;
    out.structure = {
      lang: document.documentElement.getAttribute('lang'),
      landmarks: { header: q('header,[role=banner]'), nav: q('nav,[role=navigation]'), main: q('main,[role=main]'), footer: q('footer,[role=contentinfo]') },
      h1: q('h1'), headingSkips: skips, imgs: imgs.length, imgsAlt: withAlt, inputs: fields.length, inputsLabelled: labelled
    };
  });

  safe('head', function () {
    var meta = function (sel) { var m = document.querySelector(sel); return m ? m.getAttribute('content') : null; };
    var org = null;
    Array.prototype.forEach.call(document.querySelectorAll('script[type="application/ld+json"]'), function (s) {
      if (org) return;
      try {
        var data = JSON.parse(s.textContent || 'null');
        var items = Array.isArray(data) ? data : data && data['@graph'] ? data['@graph'] : [data];
        items.forEach(function (it) {
          if (org || !it) return;
          var type = [].concat(it['@type'] || []).join(' ');
          if (/Organization|Corporation|Brand/.test(type)) {
            var logo = typeof it.logo === 'string' ? it.logo : it.logo && it.logo.url;
            org = { name: it.name, logo: logo, slogan: it.slogan, sameAs: [].concat(it.sameAs || []).slice(0, 12) };
          }
        });
      } catch (e) { /* ignore bad JSON-LD */ }
    });
    out.head = {
      themeColors: Array.prototype.map.call(document.querySelectorAll('meta[name="theme-color"]'), function (m) { return { content: m.getAttribute('content'), media: m.getAttribute('media') }; }),
      manifest: (document.querySelector('link[rel="manifest"]') || {}).href || null,
      icons: Array.prototype.slice.call(document.querySelectorAll('link[rel~="icon"],link[rel="apple-touch-icon"],link[rel="mask-icon"]'), 0, 8)
        .map(function (l) { return { rel: l.getAttribute('rel'), sizes: l.getAttribute('sizes'), href: l.href }; }),
      ogImage: meta('meta[property="og:image"]'),
      twitterImage: meta('meta[name="twitter:image"]'),
      siteName: meta('meta[property="og:site_name"]'),
      org: org
    };
  });

  safe('copy', function () {
    function texts(sel, n, max, skip) {
      var seen = {};
      var list = [];
      Array.prototype.forEach.call(document.querySelectorAll(sel), function (el) {
        if (list.length >= n) return;
        if (skip && skip(el)) return;
        var r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) return;
        var t = clean(el.innerText || el.textContent, max);
        if (!t || seen[t]) return;
        seen[t] = true;
        list.push(t);
      });
      return list;
    }
    var headings = [];
    // Copy the site hides from users (a decorative product-screenshot mockup,
    // an inert panel) is not the brand's voice.
    // Only a decorative region counts. Modal libraries also set aria-hidden /
    // inert on the page behind an open dialog (typically the app root, which
    // holds <main>), and that page is still the brand's copy. A hidden region
    // without the main content (a mockup, an off-canvas menu, a closed
    // overlay) is decorative or dormant.
    // A link drawn as a button. roleOf's test (an opaque fill or a border) is
    // kept for the colour and component measurements; CTAs also accept the
    // ghost / secondary style: a faint fill or a visible box-shadow ring
    // (e.g. rgba(255,255,255,0.05) with a 1px inset shadow), never plain
    // inline text.
    function visiblePaint(c) {
      return !!c && c !== 'transparent' && c !== 'none' && !/(?:,|\/)\s*0(?:\.0+)?\s*\)$/.test(c);
    }
    // True when some box-shadow layer can be seen: a non-transparent colour
    // and a non-zero offset, blur or spread. Utility CSS (e.g. Tailwind's
    // ring variables) leaves "rgba(0, 0, 0, 0) 0px 0px 0px 0px" on plain
    // elements, which is not a button outline.
    function visibleShadow(v) {
      if (!v || v === 'none') return false;
      return v.split(/,(?![^(]*\))/).some(function (layer) {
        var color = layer.match(/(?:rgba?|hsla?|color|oklch|oklab|lab|lch)\([^)]*\)|#[0-9a-f]{3,8}\b/i);
        if (color && !visiblePaint(color[0])) return false;
        if (color && /^#[0-9a-f]{8}$/i.test(color[0]) && /00$/.test(color[0])) return false;
        var rest = color ? layer.replace(color[0], ' ') : layer;
        return (rest.match(/-?[\d.]+px/g) || []).some(function (n) { return parseFloat(n) !== 0; });
      });
    }
    function buttonShapedLink(el) {
      var cs = getComputedStyle(el);
      var rect = el.getBoundingClientRect();
      if (roleOf(el, cs, rect) === 'button') return true;
      if (cs.display === 'inline') return false;
      if (px(cs.paddingLeft) < 8 || rect.height < 28 || rect.height > 72) return false;
      var border = px(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none' && visiblePaint(cs.borderTopColor);
      return visiblePaint(cs.backgroundColor) || border || visibleShadow(cs.boxShadow);
    }
    function hiddenFromUsers(el) {
      var a = el.closest('[aria-hidden="true"], [inert]');
      while (a) {
        var pageScale = a === document.body || a === document.documentElement ||
          !!a.querySelector('main, [role="main"]');
        if (!pageScale) return true;
        a = a.parentElement ? a.parentElement.closest('[aria-hidden="true"], [inert]') : null;
      }
      return false;
    }
    Array.prototype.forEach.call(document.querySelectorAll('h1,h2,h3'), function (h) {
      if (headings.length >= 20 || hiddenFromUsers(h)) return;
      var t = clean(h.innerText || h.textContent, 120);
      if (t) headings.push({ level: parseInt(h.tagName[1], 10), text: t });
    });
    out.copy = {
      headings: headings,
      // Not CTAs: nav items, menu entries and dropdown/disclosure triggers
      // (e.g. a "Product" mega-menu button or a language picker), and
      // decorative UI the site hides from users, such as buttons inside a
      // product-screenshot mockup (aria-hidden / inert, or tabindex="-1").
      // Links count only when they look like buttons: by class name, or by
      // shape for sites whose class names are hashed (CSS modules).
      ctas: texts('button, a, [role="button"], input[type="submit"]', 30, 60, function (el) {
        if (hiddenFromUsers(el) || el.closest('nav, [role="navigation"], [role="menu"], [role="menubar"], [role="tablist"], [role="listbox"]') ||
          el.hasAttribute('aria-haspopup') || el.hasAttribute('aria-expanded') ||
          (el.hasAttribute('tabindex') && el.tabIndex < 0)) return true;
        if (el.tagName !== 'A' || el.getAttribute('role') === 'button') return false;
        if (/btn|button/i.test(typeof el.className === 'string' ? el.className : '')) return false;
        return !buttonShapedLink(el);
      }),
      nav: texts('nav a', 20, 40, hiddenFromUsers),
      paragraphs: texts('main p, p', 12, 280, hiddenFromUsers).filter(function (p) { return p.length >= 40; })
    };
  });

  out.ms = Math.round(performance.now() - T0);
  var json = JSON.stringify(out);
  var trims = [
    function () { if (out.css) out.css.states = out.css.states.slice(0, 20); },
    function () { if (out.copy) out.copy.paragraphs = out.copy.paragraphs.slice(0, 4); },
    function () { out.typography = (out.typography || []).slice(0, 15); out.contrast = (out.contrast || []).slice(0, 15); },
    function () { out.colors = (out.colors || []).slice(0, 20); out.spacing = top(out.spacing || {}, 20); },
    function () { delete out.head; delete out.copy; }
  ];
  for (var k = 0; json.length > MAX_CHARS && k < trims.length; k++) { trims[k](); json = JSON.stringify(out); }
  return json;
} catch (fatal) {
  // Never let the action fail: Firecrawl would then retry the whole capture.
  return JSON.stringify({ v: 1, errors: ['fatal: ' + String((fatal && fatal.message) || fatal).slice(0, 200)] });
} })()`;

/**
 * Picks our measurement out of Firecrawl's `actions.javascriptReturns`.
 * Other scripts (overlay dismissal) return nothing; ours returns a JSON
 * string with `v`. Returns null when it is missing, malformed, too big, or
 * measured no colours and no text.
 */
export function parseMeasurement(returns: Array<{ type?: string; value?: unknown }> | null | undefined): PageMeasurement | null {
  if (!returns?.length) return null;
  for (let i = returns.length - 1; i >= 0; i--) {
    const value = returns[i]?.value;
    let parsed: unknown = value;
    if (typeof value === 'string') {
      if (value.length > MAX_MEASUREMENT_CHARS * 1.2 || !value.startsWith('{')) continue;
      try {
        parsed = JSON.parse(value);
      } catch {
        continue;
      }
    }
    if (parsed && typeof parsed === 'object' && (parsed as { v?: unknown }).v === MEASUREMENT_VERSION) {
      const m = parsed as PageMeasurement;
      // A run that measured no colours or text (script failure, blank page)
      // would count as evidence that nothing exists: treat it as missing.
      return m.colors?.length || m.typography?.length ? m : null;
    }
  }
  return null;
}
