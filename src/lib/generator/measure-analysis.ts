/**
 * Turns the raw browser measurement (measure-page.ts) into design facts.
 *
 * Code measures, the model names: everything here is deterministic and
 * unit-tested, and the result goes to the extraction and author prompts as
 * the highest-confidence evidence. Each fact is only reported when the
 * measurement supports it; `absent` lists what was looked for and not found,
 * so the model states it instead of inventing it.
 */
import { contrastRatio, parseHex } from '@/lib/quality/color-math';
import type { PageMeasurement } from './measure-page';

// ─── Colour maths ────────────────────────────────────────────

interface OkLab {
  L: number;
  a: number;
  b: number;
}

function srgbToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

export function hexToOklab(hex: string): OkLab | null {
  const rgb = parseHex(hex);
  if (!rgb) return null;
  const r = srgbToLinear(rgb.r);
  const g = srgbToLinear(rgb.g);
  const b = srgbToLinear(rgb.b);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

/** Perceptual distance (OKLab ΔE × 100). Under ~2 reads as the same colour. */
export function deltaE(a: string, b: string): number {
  const x = hexToOklab(a);
  const y = hexToOklab(b);
  if (!x || !y) return Infinity;
  return Math.hypot(x.L - y.L, x.a - y.a, x.b - y.b) * 100;
}

/** OKLCH chroma; neutrals (greys, near-black, near-white) sit under ~0.04. */
export function chroma(hex: string): number {
  const c = hexToOklab(hex);
  return c ? Math.hypot(c.a, c.b) : 0;
}

export function lightness(hex: string): number {
  return hexToOklab(hex)?.L ?? 0;
}

const SAME_COLOR_DELTA = 2;
const NEUTRAL_CHROMA = 0.04;

// ─── Result types ────────────────────────────────────────────

export type ColorRole =
  | 'background'
  | 'surface'
  | 'on-surface'
  | 'on-surface-muted'
  | 'primary'
  | 'on-primary'
  | 'outline'
  | 'accent';

export interface MeasuredColor {
  hex: string;
  /** Share of all measured usage, 0–1, rounded to 0.01. */
  share: number;
  usedAs: Array<'background' | 'text' | 'border' | 'button'>;
  role?: ColorRole;
}

export interface TypeStyle {
  family: string;
  size: number;
  weight: number;
  lineHeight: string;
  letterSpacing: string;
  transform?: string;
  roles: string[];
  share: number;
}

export interface CopyFacts {
  headingCase: CaseStyle | 'mixed';
  ctaCase: CaseStyle | 'mixed';
  ctaVerbs: string[];
  avgHeadingWords: number | null;
  avgSentenceWords: number | null;
  person: 'second-person (you)' | 'first-person plural (we)' | 'both' | 'neither';
  exclamations: number;
  emoji: number;
  questionHeadings: number;
  quotes: { h1: string[]; headings: string[]; ctas: string[]; sentences: string[]; nav: string[] };
}

export type CaseStyle = 'sentence' | 'title' | 'upper' | 'lower';

export interface MeasuredFacts {
  theme: 'light' | 'dark';
  colors: MeasuredColor[];
  typography: {
    families: Array<{ family: string; share: number; roles: string[] }>;
    styles: TypeStyle[];
    baseSize: number | null;
    scale: { ratio: number; name: string; fit: number } | null;
    /** Letter-spacing at display sizes, in em, when the site tightens or loosens it. */
    tracking: Array<{ size: number; em: number }>;
    features: string[];
    loaded: string[];
    hosts: string[];
  };
  spacing: { base: number | null; common: number[]; containerMaxWidth: string | null };
  radius: Record<string, string>;
  elevation: { flat: boolean; levels: Array<{ level: number; shadow: string; blur: number }>; rings: string[]; backdropBlur: boolean };
  components: {
    buttons: Array<Record<string, string | number>>;
    inputs: Array<Record<string, string | number>>;
    cards: Array<Record<string, string | number>>;
  };
  states: MeasuredState[];
  motion: {
    durations: { fast?: string; base?: string; slow?: string };
    easings: Array<{ value: string; name: string }>;
    properties: string[];
    transformOpacityOnly: boolean;
    overshoot: boolean;
    keyframes: string[];
    running: number;
  } | null;
  breakpoints: number[];
  fluidType: boolean;
  containerQueries: boolean;
  accessibility: {
    contrast: Array<{ fg: string; bg: string; ratio: number; large: boolean; passes: boolean; sample: string }>;
    failing: number;
    focusVisible: boolean | null;
    outlineRemoved: number;
    smallTargets: { small: number; total: number } | null;
    reducedMotion: boolean | null;
    lang: string | null;
    landmarks: string[];
    h1Count: number | null;
    headingSkips: number | null;
    altCoverage: number | null;
    labelCoverage: number | null;
  };
  libraries: { uiKit: string[]; animation: string[]; icons: string[]; siteBuilder: string[] };
  icons: { style: 'stroke' | 'fill' | 'mixed'; strokeWidth: string | null; size: number | null } | null;
  imagery: { count: number; commonRatio: string | null; rounded: boolean; filtered: boolean } | null;
  brandAssets: {
    themeColors: string[];
    ogImage: string | null;
    siteName: string | null;
    slogan: string | null;
    socials: string[];
    hasManifest: boolean;
  } | null;
  copy: CopyFacts | null;
  absent: string[];
  coverage: { sheets: number; blockedSheets: number; elements: number; truncated: boolean };
  /** Desktop vs phone-width comparison, when the mobile pass returned a measurement. */
  mobile: MobileFacts | null;
}

// ─── Helpers ─────────────────────────────────────────────────

const sortedEntries = (map: Record<string, number> | undefined) =>
  Object.entries(map ?? {}).sort((a, b) => b[1] - a[1]);

const round2 = (n: number) => Math.round(n * 100) / 100;

function mode(map: Record<string, number> | undefined): string | null {
  return sortedEntries(map)[0]?.[0] ?? null;
}

// ─── Colours ─────────────────────────────────────────────────

interface ColorUsage {
  hex: string;
  bg: number;
  text: number;
  border: number;
  cta: number;
}

/** Merges colours closer than SAME_COLOR_DELTA into the more-used one. */
export function clusterColors(colors: ColorUsage[]): ColorUsage[] {
  const weight = (c: ColorUsage) => c.bg / 1000 + c.text + c.border * 20 + c.cta * 200;
  const sorted = [...colors].sort((a, b) => weight(b) - weight(a));
  const clusters: ColorUsage[] = [];
  for (const c of sorted) {
    const into = clusters.find((k) => deltaE(k.hex, c.hex) < SAME_COLOR_DELTA);
    if (into) {
      into.bg += c.bg;
      into.text += c.text;
      into.border += c.border;
      into.cta += c.cta;
    } else {
      clusters.push({ ...c });
    }
  }
  return clusters;
}

export function analyzeColors(
  m: PageMeasurement,
): { colors: MeasuredColor[]; theme: 'light' | 'dark' } {
  const clusters = clusterColors((m.colors ?? []).filter((c) => parseHex(c.hex)));
  const pageBg = m.pageBg && parseHex(m.pageBg) ? m.pageBg : clusters.sort((a, b) => b.bg - a.bg)[0]?.hex ?? '#FFFFFF';
  const theme: 'light' | 'dark' = lightness(pageBg) < 0.5 ? 'dark' : 'light';

  const totals = clusters.reduce(
    (t, c) => ({ bg: t.bg + c.bg, text: t.text + c.text, border: t.border + c.border }),
    { bg: 0, text: 0, border: 0 },
  );
  const usage = (c: ColorUsage) =>
    (totals.bg ? c.bg / totals.bg : 0) + (totals.text ? c.text / totals.text : 0) + (totals.border ? c.border / totals.border : 0) * 0.5;
  const totalUsage = clusters.reduce((n, c) => n + usage(c), 0) || 1;

  const roles = new Map<string, ColorRole>();
  const assign = (hex: string | undefined, role: ColorRole) => {
    if (hex && !roles.has(hex) && ![...roles.values()].includes(role)) roles.set(hex, role);
  };
  const background = clusters.find((c) => deltaE(c.hex, pageBg) < SAME_COLOR_DELTA)?.hex ?? pageBg;
  assign(background, 'background');

  const byCta = clusters.filter((c) => c.cta > 0).sort((a, b) => b.cta - a.cta);
  const primary = byCta.find((c) => chroma(c.hex) >= NEUTRAL_CHROMA) ?? byCta[0];
  if (primary && primary.hex !== background) assign(primary.hex, 'primary');
  const onPrimary = primary
    ? (m.components?.buttons ?? []).find((b) => typeof b.bg === 'string' && deltaE(String(b.bg), primary.hex) < SAME_COLOR_DELTA)?.color
    : undefined;
  if (typeof onPrimary === 'string' && parseHex(onPrimary)) {
    const hit = clusters.find((c) => deltaE(c.hex, onPrimary) < SAME_COLOR_DELTA);
    if (hit && !roles.has(hit.hex)) assign(hit.hex, 'on-primary');
  }

  // The two most-used neutral text colours: the higher-contrast one is the
  // main text colour, the other the muted one (secondary copy, captions).
  const texts = clusters.filter((c) => c.text > 0 && !roles.has(c.hex)).sort((a, b) => b.text - a.text);
  const neutralTexts = texts.filter((c) => chroma(c.hex) < NEUTRAL_CHROMA && c.text >= (texts[0]?.text ?? 0) * 0.1).slice(0, 2);
  const contrastWithBg = (hex: string) => contrastRatio(hex, background) ?? 0;
  const [mainText, otherText] = [...neutralTexts].sort((a, b) => contrastWithBg(b.hex) - contrastWithBg(a.hex));
  assign((mainText ?? texts[0])?.hex, 'on-surface');
  if (mainText && otherText && Math.abs(lightness(mainText.hex) - lightness(otherText.hex)) > 0.05) {
    assign(otherText.hex, 'on-surface-muted');
  }

  const surface = clusters
    .filter((c) => !roles.has(c.hex) && c.bg >= totals.bg * 0.02 && Math.abs(lightness(c.hex) - lightness(background)) < 0.15)
    .sort((a, b) => b.bg - a.bg)[0];
  assign(surface?.hex, 'surface');
  const outline = clusters.filter((c) => !roles.has(c.hex) && c.border > 0).sort((a, b) => b.border - a.border)[0];
  assign(outline?.hex, 'outline');
  const accent = clusters
    .filter((c) => !roles.has(c.hex) && chroma(c.hex) >= NEUTRAL_CHROMA)
    .sort((a, b) => usage(b) - usage(a))[0];
  assign(accent?.hex, 'accent');

  const colors: MeasuredColor[] = clusters
    .map((c) => {
      const usedAs: MeasuredColor['usedAs'] = [];
      if (c.bg > 0) usedAs.push('background');
      if (c.text > 0) usedAs.push('text');
      if (c.border > 0) usedAs.push('border');
      if (c.cta > 0) usedAs.push('button');
      return { hex: c.hex, share: round2(usage(c) / totalUsage), usedAs, ...(roles.get(c.hex) ? { role: roles.get(c.hex) } : {}) };
    })
    .filter((c) => c.role || c.share >= 0.01)
    .sort((a, b) => Number(Boolean(b.role)) - Number(Boolean(a.role)) || b.share - a.share)
    .slice(0, 16);
  return { colors, theme };
}

// ─── Typography ──────────────────────────────────────────────

// No Minor Second (1.067): its steps are so dense that any sizes fit it.
const SCALE_RATIOS: Array<[number, string]> = [
  [1.125, 'Major Second'],
  [1.2, 'Minor Third'],
  [1.25, 'Major Third'],
  [1.333, 'Perfect Fourth'],
  [1.414, 'Augmented Fourth'],
  [1.5, 'Perfect Fifth'],
  [1.618, 'Golden Ratio'],
];

/**
 * Fits sizes to base × ratio^k. Error is each size's distance to its nearest
 * step as a fraction of one step (0 = on a step, 0.5 = halfway), averaged, so
 * small ratios don't win just by having denser steps. Null when fewer than 4
 * distinct sizes or no ratio fits within `maxError`.
 */
export function fitTypeScale(
  sizes: number[],
  base: number,
  maxError = 0.08,
): { ratio: number; name: string; fit: number } | null {
  const distinct = [...new Set(sizes.filter((s) => s > 0).map((s) => Math.round(s * 2) / 2))];
  if (distinct.length < 4 || base <= 0) return null;
  let best: { ratio: number; name: string; fit: number } | null = null;
  for (const [ratio, name] of SCALE_RATIOS) {
    const step = Math.log(ratio);
    const err =
      distinct.reduce((sum, s) => {
        const k = Math.log(s / base) / step;
        return sum + Math.abs(k - Math.round(k));
      }, 0) / distinct.length;
    if (!best || err < best.fit) best = { ratio, name, fit: round2(err) };
  }
  return best && best.fit <= maxError ? best : null;
}

export function analyzeTypography(m: PageMeasurement): MeasuredFacts['typography'] {
  const groups = m.typography ?? [];
  const totalChars = groups.reduce((n, g) => n + g.chars, 0) || 1;
  const families = new Map<string, { chars: number; roles: Set<string> }>();
  for (const g of groups) {
    const f = families.get(g.family) ?? { chars: 0, roles: new Set<string>() };
    f.chars += g.chars;
    Object.keys(g.roles).forEach((r) => f.roles.add(r));
    families.set(g.family, f);
  }
  const bodyGroups = groups.filter((g) => (g.roles.body ?? 0) > 0).sort((a, b) => (b.roles.body ?? 0) - (a.roles.body ?? 0));
  const baseSize = bodyGroups[0]?.size ?? null;

  const styles: TypeStyle[] = groups
    .filter((g) => g.chars / totalChars >= 0.005 || Object.keys(g.roles).some((r) => /^h[1-3]$/.test(r)))
    .slice(0, 14)
    .map((g) => ({
      family: g.family,
      size: g.size,
      weight: g.weight,
      lineHeight: g.lh,
      letterSpacing: g.ls,
      ...(g.tt && g.tt !== 'none' ? { transform: g.tt } : {}),
      roles: sortedEntries(g.roles).map(([r]) => r),
      share: round2(g.chars / totalChars),
    }))
    .sort((a, b) => b.size - a.size);

  // The scale is the heading and body sizes; buttons and UI labels often sit off it.
  const scaleSizes = styles
    .filter((s) => s.roles.some((r) => r === 'body' || /^h[1-6]$/.test(r)))
    .filter((s) => baseSize === null || s.size >= baseSize * 0.7)
    .map((s) => s.size);
  const tracking = styles
    .filter((s) => s.size >= 24 && /px$/.test(s.letterSpacing) && parseFloat(s.letterSpacing) !== 0)
    .map((s) => ({ size: s.size, em: round2(parseFloat(s.letterSpacing) / s.size) }))
    .filter((t, i, all) => all.findIndex((x) => x.size === t.size) === i);

  return {
    families: [...families.entries()]
      .map(([family, f]) => ({ family, share: round2(f.chars / totalChars), roles: [...f.roles] }))
      .sort((a, b) => b.share - a.share)
      .slice(0, 4),
    styles,
    baseSize,
    scale: baseSize ? fitTypeScale(scaleSizes, baseSize) : null,
    tracking,
    features: [...new Set(groups.map((g) => g.features).filter(Boolean))].slice(0, 4),
    loaded: [...new Set((m.fontsLoaded ?? []).map((f) => f.family))].slice(0, 8),
    hosts: m.fontHosts ?? [],
  };
}

// ─── Spacing ─────────────────────────────────────────────────

/** Largest unit (8, 4 or 2) that most measured spacing values are multiples of. */
export function spacingBase(histogram: Record<string, number> | undefined): number | null {
  const entries = Object.entries(histogram ?? {})
    .map(([v, n]) => [Number(v), n] as const)
    .filter(([v]) => v >= 2);
  const total = entries.reduce((n, [, c]) => n + c, 0);
  if (total < 10) return null;
  for (const [unit, need] of [
    [8, 0.75],
    [4, 0.75],
    [2, 0.75],
  ] as const) {
    const share = entries.reduce((n, [v, c]) => (Math.abs(v / unit - Math.round(v / unit)) < 0.05 ? n + c : n), 0) / total;
    if (share >= need) return unit;
  }
  return null;
}

// ─── Elevation ───────────────────────────────────────────────

/** Splits a box-shadow list into layers, ignoring commas inside colour functions. */
function shadowLayers(value: string): string[] {
  return value.split(/,(?![^(]*\))/).map((s) => s.trim()).filter(Boolean);
}

/** Blur and spread of one layer: the third and fourth lengths. */
function layerGeometry(layer: string): { blur: number; spread: number; inset: boolean } {
  const lengths = layer.replace(/(?:rgba?|hsla?|oklch|oklab|color|lab|lch)\([^)]*\)/g, '').match(/-?\d*\.?\d+px|\b0\b/g) ?? [];
  return {
    blur: lengths[2] ? parseFloat(lengths[2]) : 0,
    spread: lengths[3] ? parseFloat(lengths[3]) : 0,
    inset: /\binset\b/.test(layer),
  };
}

export function analyzeElevation(m: PageMeasurement): MeasuredFacts['elevation'] {
  const levels: Array<{ shadow: string; blur: number; count: number }> = [];
  const rings: string[] = [];
  for (const { value, count } of m.shadows ?? []) {
    const layers = shadowLayers(value).map(layerGeometry);
    const visible = layers.filter((l) => !l.inset);
    if (visible.length === 0) continue;
    const blur = Math.max(...visible.map((l) => l.blur));
    if (blur === 0) {
      // 0-blur shadows with spread are focus or border rings, not depth.
      if (visible.some((l) => l.spread > 0) && rings.length < 3) rings.push(value);
      continue;
    }
    levels.push({ shadow: value, blur, count });
  }
  // Group shadows whose blur is within 2px; keep the most used of each group.
  levels.sort((a, b) => a.blur - b.blur);
  const grouped: Array<{ shadow: string; blur: number; count: number }> = [];
  for (const l of levels) {
    const last = grouped[grouped.length - 1];
    if (last && l.blur - last.blur <= 2) {
      if (l.count > last.count) Object.assign(last, l);
    } else {
      grouped.push({ ...l });
    }
  }
  return {
    flat: grouped.length === 0,
    levels: grouped.slice(0, 5).map((g, i) => ({ level: i + 1, shadow: g.shadow, blur: g.blur })),
    rings,
    backdropBlur: (m.backdropBlur ?? 0) > 0,
  };
}

// ─── Motion ──────────────────────────────────────────────────

const KNOWN_EASINGS: Array<[RegExp, string]> = [
  [/^ease$|^cubic-bezier\(0?\.25, ?0?\.1, ?0?\.25, ?1\)$/, 'ease (CSS default)'],
  [/^ease-in-out$|^cubic-bezier\(0?\.42, ?0, ?0?\.58, ?1\)$/, 'ease-in-out'],
  [/^ease-out$|^cubic-bezier\(0, ?0, ?0?\.58, ?1\)$/, 'ease-out'],
  [/^ease-in$|^cubic-bezier\(0?\.42, ?0, ?1, ?1\)$/, 'ease-in'],
  [/^linear$/, 'linear'],
  [/^cubic-bezier\(0?\.4, ?0, ?0?\.2, ?1\)$/, 'standard (Material / Tailwind default)'],
  [/^cubic-bezier\(0?\.16, ?1, ?0?\.3, ?1\)$/, 'expo-out'],
  [/^cubic-bezier\(0?\.22, ?1, ?0?\.36, ?1\)$/, 'quint-out'],
  [/^cubic-bezier\(0?\.33, ?1, ?0?\.68, ?1\)$/, 'cubic-out'],
  [/^cubic-bezier\(0?\.65, ?0, ?0?\.35, ?1\)$/, 'cubic-in-out'],
  [/^cubic-bezier\(0, ?0, ?0?\.2, ?1\)$/, 'decelerate (Material)'],
  [/^cubic-bezier\(0?\.4, ?0, ?1, ?1\)$/, 'accelerate (Material)'],
];

export function easingName(value: string): string {
  const v = value.trim().toLowerCase();
  for (const [re, name] of KNOWN_EASINGS) if (re.test(v)) return name;
  const bez = /^cubic-bezier\(([^)]+)\)$/.exec(v);
  if (bez) {
    const [, y1, , y2] = bez[1].split(',').map((n) => parseFloat(n));
    if (y1 > 1 || y2 > 1 || y1 < 0 || y2 < 0) return 'custom overshoot (bounce/back)';
    return 'custom curve';
  }
  return v;
}

export function analyzeMotion(m: PageMeasurement): MeasuredFacts['motion'] {
  const mo = m.motion;
  if (!mo) return null;
  const durations = sortedEntries(mo.durations).map(([ms, n]) => [Number(ms), n] as const);
  if (durations.length === 0 && Object.keys(mo.animations ?? {}).length === 0 && (mo.keyframes ?? []).length === 0) {
    return null;
  }
  const pick = (lo: number, hi: number) => {
    const hit = durations.filter(([ms]) => ms > lo && ms <= hi).sort((a, b) => b[1] - a[1])[0];
    return hit ? `${hit[0]}ms` : undefined;
  };
  const props = sortedEntries(mo.properties).map(([p]) => p).filter(Boolean);
  const easings = sortedEntries(mo.easings)
    .slice(0, 4)
    .map(([value]) => ({ value, name: easingName(value) }));
  return {
    durations: {
      ...(pick(0, 160) ? { fast: pick(0, 160) } : {}),
      ...(pick(160, 350) ? { base: pick(160, 350) } : {}),
      ...(pick(350, 10_000) ? { slow: pick(350, 10_000) } : {}),
    },
    easings,
    properties: props.slice(0, 6),
    transformOpacityOnly: props.length > 0 && props.every((p) => p === 'transform' || p === 'opacity'),
    overshoot: easings.some((e) => e.name.startsWith('custom overshoot')),
    keyframes: (mo.keyframes ?? []).slice(0, 8),
    running: mo.running ?? 0,
  };
}

// ─── Breakpoints ─────────────────────────────────────────────

/** min-width values as they are, max-width values as the next pixel up. */
export function breakpoints(m: PageMeasurement): number[] {
  const counts = new Map<number, number>();
  for (const [v, n] of Object.entries(m.css?.minWidths ?? {})) counts.set(Number(v), (counts.get(Number(v)) ?? 0) + n);
  for (const [v, n] of Object.entries(m.css?.maxWidths ?? {})) {
    const up = Number(v) + 1;
    counts.set(up, (counts.get(up) ?? 0) + n);
  }
  return [...counts.entries()]
    .filter(([v]) => v >= 320 && v <= 2560)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([v]) => v)
    .sort((a, b) => a - b);
}

// ─── Accessibility ───────────────────────────────────────────

export function analyzeAccessibility(m: PageMeasurement): MeasuredFacts['accessibility'] {
  const pairs = (m.contrast ?? [])
    .map((p) => {
      const ratio = contrastRatio(p.fg, p.bg);
      return ratio === null ? null : { fg: p.fg, bg: p.bg, ratio: round2(ratio), large: p.large, passes: ratio >= (p.large ? 3 : 4.5), sample: p.sample };
    })
    .filter((p): p is NonNullable<typeof p> => p !== null);
  const s = m.structure;
  const cssReadable = m.css ? m.css.blocked === 0 : false;
  return {
    contrast: pairs.slice(0, 10),
    failing: pairs.filter((p) => !p.passes).length,
    focusVisible: m.css ? (m.css.focusVisibleRules > 0 ? true : cssReadable ? false : null) : null,
    outlineRemoved: m.css?.outlineNoneRules ?? 0,
    smallTargets: m.targets ? { small: m.targets.small, total: m.targets.total } : null,
    reducedMotion: m.css ? (m.css.reducedMotion ? true : cssReadable ? false : null) : null,
    lang: s?.lang ?? null,
    landmarks: s ? Object.entries(s.landmarks).filter(([, n]) => n > 0).map(([k]) => k) : [],
    h1Count: s?.h1 ?? null,
    headingSkips: s?.headingSkips ?? null,
    altCoverage: s && s.imgs > 0 ? round2(s.imgsAlt / s.imgs) : null,
    labelCoverage: s && s.inputs > 0 ? round2(s.inputsLabelled / s.inputs) : null,
  };
}

// ─── Libraries ───────────────────────────────────────────────

const UI_KITS = new Set(['shadcn', 'radix', 'mui', 'chakra', 'bootstrap', 'material-web', 'tailwind']);
const ANIMATION = new Set(['gsap', 'gsap-scrolltrigger', 'framer-motion', 'lenis', 'locomotive-scroll', 'aos', 'lottie', 'rive', 'three', 'spline', 'barba', 'swiper', 'webgl-canvas']);
const BUILDERS = new Set(['framer-site', 'webflow']);

function splitLibraries(libs: string[] = []): MeasuredFacts['libraries'] {
  return {
    uiKit: libs.filter((l) => UI_KITS.has(l)),
    animation: libs.filter((l) => ANIMATION.has(l)),
    icons: libs.filter((l) => l.startsWith('icons:')).map((l) => l.slice(6)),
    siteBuilder: libs.filter((l) => BUILDERS.has(l)),
  };
}

// ─── Copy ────────────────────────────────────────────────────

const SMALL_WORDS = new Set(['a', 'an', 'and', 'as', 'at', 'but', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'vs', 'via', 'with', 'from', 'into']);

/** Casing of a short line. Words that are all caps (acronyms) or contain digits are ignored. */
export function caseOf(text: string): CaseStyle | null {
  const words = text.match(/\p{L}[\p{L}'’-]*/gu) ?? [];
  if (words.length === 0) return null;
  const letters = words.join('');
  if (letters.length >= 3 && letters === letters.toUpperCase() && letters !== letters.toLowerCase()) return 'upper';
  if (letters === letters.toLowerCase()) return 'lower';
  const rest = words.slice(1).filter((w) => !SMALL_WORDS.has(w.toLowerCase()) && w !== w.toUpperCase());
  if (rest.length === 0) return 'sentence';
  // Title case capitalises (nearly) every significant word; any lowercase
  // significant word means sentence case, where capitals are proper nouns.
  const capped = rest.filter((w) => w[0] === w[0].toUpperCase()).length;
  if (capped / rest.length >= 0.8) return 'title';
  return 'sentence';
}

function majority(cases: Array<CaseStyle | null>): CaseStyle | 'mixed' {
  const counts = new Map<CaseStyle, number>();
  for (const c of cases) if (c) counts.set(c, (counts.get(c) ?? 0) + 1);
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  const [best, n] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
  return best && n / total >= 0.6 ? best : 'mixed';
}

const EMOJI = /\p{Extended_Pictographic}/gu;

// Whole-label matches only, so a product CTA that mentions cookies or consent
// (e.g. "Try Cookiebot", "Automate consent workflows") is kept.
const CHROME_CTA =
  /^(?:skip (?:to )?(?:the )?(?:main )?(?:content|main|navigation|nav)(?:\s*[→»›>])?$|(?:accept|reject|decline|allow|deny|manage|customi[sz]e)(?: all| only)?(?: necessary| essential| optional)? cookies?$|cookies? (?:settings|preferences|policy|choices)$|(?:consent|privacy) (?:settings|preferences|choices)$)/i;
// A bare "Accept all" / "Reject all" is a consent control only next to a
// cookie or consent control, not next to any CTA that mentions privacy.
const BARE_CONSENT = /^(?:accept|reject|decline|allow) all$/i;
const isConsentControl = (t: string) => CHROME_CTA.test(t) && !/^skip\b/i.test(t);

export function analyzeCopy(copy: PageMeasurement['copy']): CopyFacts | null {
  if (!copy) return null;
  // A "CTA" whose text is also a nav link is navigation (older measurements
  // and sites whose menus aren't in <nav> still collect these as buttons).
  // Skip links and cookie/consent controls are site chrome, not brand CTAs.
  const navText = new Set(copy.nav.map((n) => n.trim().toLowerCase()));
  const consentContext = copy.ctas.some((c) => isConsentControl(c.trim()));
  const ctas = copy.ctas.filter((c) => {
    const t = c.trim();
    return !navText.has(t.toLowerCase()) && !CHROME_CTA.test(t) && !(consentContext && BARE_CONSENT.test(t));
  });
  if (copy.headings.length === 0 && ctas.length === 0) return null;
  const headings = copy.headings.map((h) => h.text);
  const sentences = copy.paragraphs.flatMap((p) => p.split(/(?<=[.!?])\s+/)).filter((s) => s.split(/\s+/).length >= 4);
  const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
  const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null);
  const allText = [...headings, ...copy.paragraphs, ...ctas].join(' ');
  const you = (allText.match(/\byou(?:r|rs|'re|’re)?\b/gi) ?? []).length;
  const we = (allText.match(/\b(?:we|our|us|we're|we’re)\b/gi) ?? []).length;
  const verbs = new Map<string, number>();
  for (const c of ctas) {
    const first = c.split(/\s+/)[0]?.toLowerCase().replace(/[^\p{L}-]/gu, '');
    if (first) verbs.set(first, (verbs.get(first) ?? 0) + 1);
  }
  return {
    headingCase: majority(headings.map(caseOf)),
    ctaCase: majority(ctas.map(caseOf)),
    ctaVerbs: [...verbs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([v]) => v),
    avgHeadingWords: avg(headings.map(words)),
    avgSentenceWords: avg(sentences.map(words)),
    person: you && we ? 'both' : you ? 'second-person (you)' : we ? 'first-person plural (we)' : 'neither',
    exclamations: (allText.match(/!/g) ?? []).length,
    emoji: (allText.match(EMOJI) ?? []).length,
    questionHeadings: headings.filter((h) => h.trim().endsWith('?')).length,
    quotes: {
      h1: copy.headings.filter((h) => h.level === 1).slice(0, 2).map((h) => h.text),
      headings: copy.headings.filter((h) => h.level > 1).slice(0, 5).map((h) => h.text),
      ctas: ctas.slice(0, 6),
      sentences: sentences.slice(0, 3),
      nav: copy.nav.slice(0, 8),
    },
  };
}

// ─── State rules ─────────────────────────────────────────────

/** rgb()/rgba() with full opacity → #RRGGBB, so values match the token format. */
export function rgbToHex(value: string): string {
  return value.replace(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+(1|1\.0+|100%))?\s*\)/g, (_, r, g, b) =>
    '#' + [r, g, b].map((n: string) => Math.min(255, Number(n)).toString(16).padStart(2, '0')).join('').toUpperCase(),
  );
}

/** Drops shorthand/longhand duplicates and converts colours to hex. */
export function tidyDeclarations(decl: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(decl)) out[k] = rgbToHex(v);
  if (out['background-color'] && out.background) delete out.background;
  if (out.outline && out['outline-color']) delete out['outline-color'];
  if (out['text-decoration'] && out['text-decoration-line']) delete out['text-decoration-line'];
  return out;
}

// ─── Everything ──────────────────────────────────────────────

export function analyzeMeasurement(m: PageMeasurement, mobile?: PageMeasurement | null): MeasuredFacts {
  const { colors, theme } = analyzeColors(m);
  const typography = analyzeTypography(m);
  const elevation = analyzeElevation(m);
  const motion = analyzeMotion(m);
  const bps = breakpoints(m);
  const accessibility = analyzeAccessibility(m);
  const cssReadable = Boolean(m.css && m.css.sheets > 0 && m.css.blocked === 0);

  const radius: Record<string, string> = {};
  for (const [role, values] of Object.entries(m.radius ?? {})) {
    const v = mode(values);
    if (v) radius[role] = v === 'full' ? '9999px' : v;
  }

  const icons = m.icons && m.icons.svg > 0
    ? {
        style: (m.icons.stroked >= m.icons.filled * 2 ? 'stroke' : m.icons.filled >= m.icons.stroked * 2 ? 'fill' : 'mixed') as 'stroke' | 'fill' | 'mixed',
        strokeWidth: mode(m.icons.strokeWidths),
        size: mode(m.icons.sizes) ? Number(mode(m.icons.sizes)) : null,
      }
    : null;

  const head = m.head;
  const brandAssets = head
    ? {
        themeColors: head.themeColors.map((t) => t.content).filter(Boolean).slice(0, 3),
        ogImage: head.ogImage,
        siteName: head.siteName,
        slogan: head.org?.slogan ?? null,
        socials: (head.org?.sameAs ?? []).filter((u) => /^https?:\/\//.test(u)).slice(0, 8),
        hasManifest: Boolean(head.manifest),
      }
    : null;

  const absent: string[] = [];
  if (cssReadable && !m.css!.darkMedia && !m.css!.darkScope) {
    absent.push(`Only a ${theme} theme: no prefers-color-scheme: dark rules or dark-theme class in the CSS.`);
  }
  if (elevation.flat && (m.sampled?.visible ?? 0) > 50) {
    absent.push('No box shadows on visible elements: depth comes from borders and surface colour, not elevation.');
  }
  if (!motion && (m.sampled?.visible ?? 0) > 50) absent.push('No CSS transitions or animations measured.');
  if (cssReadable && bps.length === 0) absent.push('No width-based @media breakpoints in the CSS.');
  if (cssReadable && m.css!.focusVisibleRules === 0) absent.push('No :focus-visible styles in the CSS.');
  if (cssReadable && !m.css!.reducedMotion && motion) absent.push('No prefers-reduced-motion rules, although the site animates.');
  if (m.icons && m.icons.svg === 0) absent.push('No inline SVG icons.');

  return {
    theme,
    colors,
    typography,
    spacing: {
      base: spacingBase(m.spacing),
      common: sortedEntries(m.spacing)
        .slice(0, 8)
        .map(([v]) => Number(v))
        .sort((a, b) => a - b),
      containerMaxWidth: mode(m.maxWidths),
    },
    radius,
    elevation,
    components: {
      buttons: (m.components?.buttons ?? []).slice(0, 4),
      inputs: (m.components?.inputs ?? []).slice(0, 2),
      cards: (m.components?.cards ?? []).slice(0, 2),
    },
    states: selectStates(m.css?.states ?? []),
    motion,
    breakpoints: bps,
    fluidType: (m.css?.fluidType ?? 0) > 0,
    containerQueries: (m.css?.containerQueries ?? 0) > 0,
    accessibility,
    libraries: splitLibraries(m.libraries),
    icons,
    imagery: m.images && m.images.count > 0
      ? { count: m.images.count, commonRatio: mode(m.images.ratios), rounded: m.images.rounded > m.images.count / 2, filtered: m.images.filtered > 0 }
      : null,
    brandAssets,
    copy: analyzeCopy(m.copy),
    absent,
    coverage: {
      sheets: m.css?.sheets ?? 0,
      blockedSheets: m.css?.blocked ?? 0,
      elements: m.sampled?.visible ?? 0,
      truncated: m.sampled?.truncated ?? false,
    },
    mobile: mobile ? compareViewports(m, mobile) : null,
  };
}

/** What changes between the desktop and the phone-width measurement. */
export interface MobileFacts {
  /** Phone viewport width the second pass ran at. */
  viewport: number;
  rows: Array<{ aspect: string; desktop: string; mobile: string }>;
}

const navText = (l: NonNullable<PageMeasurement['layout']>) =>
  `${l.navLinks} header link${l.navLinks === 1 ? '' : 's'}${l.menuButton ? ' + menu button' : ''}`;
const pxText = (n: number | null | undefined) => (n === null || n === undefined ? null : `${n}px`);
/** "3 per row" when one count dominates, else the two most frequent counts. */
function columnsText(cols: Record<string, number> | undefined): string | null {
  const entries = sortedEntries(cols);
  if (entries.length === 0) return null;
  const label = ([n]: [string, number]) => `${n} per row`;
  if (entries.length === 1 || entries[0][1] >= 3 * entries[1][1]) return `mostly ${label(entries[0])}`;
  return `mostly ${label(entries[0])}, some ${label(entries[1])}`;
}

/**
 * What changes between the desktop capture and the phone-width pass, from
 * the measurements alone. Rows appear only when both sides were measured; the
 * comparison is dropped unless at least two rows survive.
 */
export function compareViewports(desktop: PageMeasurement, mobile: PageMeasurement): MobileFacts | null {
  const dw = desktop.viewport?.w;
  const mw = mobile.viewport?.w;
  const d = desktop.layout;
  const m = mobile.layout;
  if (!dw || !mw || mw >= dw) return null;
  const rows: MobileFacts['rows'] = [];
  const add = (aspect: string, a: string | null, b: string | null) => {
    if (a !== null && b !== null) rows.push({ aspect, desktop: a, mobile: b });
  };
  if (d && m) {
    add('Header navigation', navText(d), navText(m));
    add('H1 size', pxText(d.h1Size), pxText(m.h1Size));
  }
  add('Body text size', pxText(analyzeTypography(desktop).baseSize), pxText(analyzeTypography(mobile).baseSize));
  if (d && m) {
    add('Side margin (at the H1)', pxText(d.h1Left), pxText(m.h1Left));
    add('Section top padding', pxText(d.sectionPad), pxText(m.sectionPad));
    add('Rows of repeated items', columnsText(d.columns), columnsText(m.columns));
  }
  return rows.length >= 2 ? { viewport: mw, rows } : null;
}

/** A hover/focus/active/disabled rule from the CSS, and the component it was matched to. */
export interface MeasuredState {
  selector: string;
  state: string;
  changes: Record<string, string>;
  /** button | input | link when the rule matched visible elements; absent in older payloads. */
  component?: string;
  /** How many sampled elements the rule matched. */
  matches?: number;
}

const MAX_STATES = 12;

/**
 * The state rules to describe. New payloads arrive matched to visible
 * components and ordered by component and state; this keeps at most two per
 * component × state so one busy bucket can't crowd out the rest. Older payloads
 * (no `comp`) keep their first rules, as before.
 */
export function selectStates(raw: NonNullable<PageMeasurement['css']>['states']): MeasuredState[] {
  const perBucket = new Map<string, number>();
  const out: MeasuredState[] = [];
  for (const s of raw) {
    if (s.comp) {
      const key = `${s.comp}|${s.state}`;
      const n = perBucket.get(key) ?? 0;
      if (n >= 2) continue;
      perBucket.set(key, n + 1);
    }
    const changes = tidyDeclarations(s.decl);
    if (Object.keys(changes).length === 0) continue;
    out.push({ selector: s.sel, state: s.state, changes, ...(s.comp ? { component: s.comp, matches: s.n } : {}) });
    if (out.length >= (s.comp ? MAX_STATES : 8)) break;
  }
  return out;
}

// ─── Prompt blocks ───────────────────────────────────────────

/** What the extraction model gets: everything except copy and brand assets. */
export function factsForExtraction(f: MeasuredFacts): Record<string, unknown> {
  return {
    theme: f.theme,
    colors: f.colors,
    typography: {
      families: f.typography.families,
      styles: f.typography.styles,
      baseSize: f.typography.baseSize,
      scale: f.typography.scale,
      tracking: f.typography.tracking,
      features: f.typography.features,
      loadedFonts: f.typography.loaded,
      fontHosts: f.typography.hosts,
    },
    spacing: f.spacing,
    radiusByElement: f.radius,
    elevation: f.elevation,
    components: f.components,
    interactionStates: f.states,
    motion: f.motion,
    breakpoints: f.breakpoints,
    fluidType: f.fluidType,
    libraries: f.libraries,
    icons: f.icons,
    imagery: f.imagery,
    absent: f.absent,
  };
}

/** What the author model gets beyond the YAML: copy, accessibility, behaviour, absences. */
export interface AuthorFacts {
  copy: CopyFacts | null;
  accessibility: MeasuredFacts['accessibility'];
  motion: MeasuredFacts['motion'];
  breakpoints: number[];
  fluidType: boolean;
  typeScale: MeasuredFacts['typography']['scale'];
  spacingBase: number | null;
  libraries: MeasuredFacts['libraries'];
  brandAssets: MeasuredFacts['brandAssets'];
  absent: string[];
  /** Exact shadow strings by level, or flat. Older payloads lack it. */
  elevation?: { flat: boolean; levels: Array<{ level: number; shadow: string }>; rings: string[] } | null;
  /** Letter-spacing in em at display sizes. */
  tracking?: Array<{ size: number; em: number }>;
  /** Where each family is served from, so the author can name the licence source. */
  fonts?: Array<{ family: string; roles: string[]; source?: FontSource }>;
  /** Hover/focus/active/disabled rules read from the CSS. */
  states?: MeasuredState[];
  /** The brand's failing contrast pairs, each with the nearest passing text colour. */
  contrastFixes?: ContrastFix[];
  /** Optional sections the measurement supports; the author writes exactly these. */
  sections?: OptionalSection[];
  /** Desktop vs phone-width measurement, when the mobile pass ran. */
  mobile?: MobileFacts | null;
  /** Stylesheets seen and how many the browser would not let us read (cross-origin). */
  coverage?: { sheets: number; blockedSheets: number };
}

export type FontSource = 'Google Fonts' | 'Adobe Fonts' | 'Bunny Fonts' | 'Monotype' | 'Hoefler&Co' | 'self-hosted' | 'unknown';
export type OptionalSection = 'Motion' | 'Responsive' | 'Accessibility' | 'Brand Assets & Channels';

export interface ContrastFix {
  fg: string;
  bg: string;
  ratio: number;
  large: boolean;
  /** Closest colour to fg (same hue, darker or lighter) that passes on bg. */
  fixedFg: string | null;
  fixedRatio: number | null;
}

const FONT_HOSTS: Array<[RegExp, FontSource]> = [
  [/fonts\.(googleapis|gstatic)\.com$/, 'Google Fonts'],
  [/typekit\.(net|com)$/, 'Adobe Fonts'],
  [/fonts\.bunny\.net$/, 'Bunny Fonts'],
  [/fonts\.net$|fonts\.com$/, 'Monotype'],
  [/typography\.com$/, 'Hoefler&Co'],
];

/** One licence source for the whole page: a single known host, else self-hosted/unknown. */
export function fontSource(hosts: string[]): FontSource {
  const known = new Set<FontSource>();
  for (const h of hosts) {
    if (h === 'self-hosted') continue;
    const hit = FONT_HOSTS.find(([re]) => re.test(h));
    known.add(hit ? hit[1] : 'unknown');
  }
  if (known.size === 1) return [...known][0];
  if (known.size === 0) return hosts.includes('self-hosted') ? 'self-hosted' : 'unknown';
  return 'unknown';
}

function toHex(r: number, g: number, b: number): string {
  const h = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`.toUpperCase();
}

/**
 * The smallest move of `fg` towards black or white (whichever direction can
 * pass) that reaches the WCAG target on `bg`. Null when neither can.
 */
export function contrastFix(fg: string, bg: string, target: number): { hex: string; ratio: number } | null {
  const rgb = parseHex(fg);
  if (!rgb) return null;
  const candidates: Array<{ hex: string; ratio: number; step: number }> = [];
  for (const end of [0, 255]) {
    for (let step = 1; step <= 100; step++) {
      const t = step / 100;
      const hex = toHex(rgb.r + (end - rgb.r) * t, rgb.g + (end - rgb.g) * t, rgb.b + (end - rgb.b) * t);
      const ratio = contrastRatio(hex, bg) ?? 0;
      if (ratio >= target) {
        candidates.push({ hex, ratio: round2(ratio), step });
        break;
      }
    }
  }
  candidates.sort((a, b) => a.step - b.step);
  return candidates[0] ? { hex: candidates[0].hex, ratio: candidates[0].ratio } : null;
}

export function contrastFixes(pairs: MeasuredFacts['accessibility']['contrast']): ContrastFix[] {
  const seen = new Set<string>();
  const out: ContrastFix[] = [];
  for (const p of pairs) {
    if (p.passes) continue;
    const key = `${p.fg}|${p.bg}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const fix = contrastFix(p.fg, p.bg, p.large ? 3 : 4.5);
    out.push({ fg: p.fg, bg: p.bg, ratio: p.ratio, large: p.large, fixedFg: fix?.hex ?? null, fixedRatio: fix?.ratio ?? null });
  }
  return out.slice(0, 4);
}

/**
 * Which optional DESIGN.md sections the measurement supports. Code decides,
 * so the author never writes a section from guesses.
 */
export function optionalSections(
  f: Pick<AuthorFacts, 'motion' | 'breakpoints' | 'fluidType' | 'accessibility' | 'brandAssets' | 'mobile'>,
): OptionalSection[] {
  const out: OptionalSection[] = [];
  const m = f.motion;
  if (m && (m.durations.fast || m.durations.base || m.durations.slow || m.easings.length > 0 || m.keyframes.length > 0)) {
    out.push('Motion');
  }
  if (f.breakpoints.length > 0 || f.fluidType || f.mobile) out.push('Responsive');
  const a = f.accessibility;
  // Contrast is the core of the section; without measured pairs it has little to say.
  if (a.contrast.length > 0) out.push('Accessibility');
  const b = f.brandAssets;
  if (b && (b.themeColors.length > 0 || b.ogImage || b.socials.length > 0 || b.hasManifest)) out.push('Brand Assets & Channels');
  return out;
}

const MAX_AUTHOR_STATES = 12;

export function factsForAuthor(f: MeasuredFacts): AuthorFacts {
  const base = {
    copy: f.copy,
    accessibility: { ...f.accessibility, contrast: f.accessibility.contrast.slice(0, 6) },
    motion: f.motion,
    breakpoints: f.breakpoints,
    fluidType: f.fluidType,
    typeScale: f.typography.scale,
    spacingBase: f.spacing.base,
    libraries: f.libraries,
    brandAssets: f.brandAssets,
    absent: f.absent,
    mobile: f.mobile,
  };
  const source = fontSource(f.typography.hosts);
  return {
    ...base,
    elevation: {
      flat: f.elevation.flat,
      levels: f.elevation.levels.map((l) => ({ level: l.level, shadow: l.shadow })),
      rings: f.elevation.rings,
    },
    tracking: f.typography.tracking,
    fonts: f.typography.families
      .slice(0, 3)
      .map((fam) => ({ family: fam.family, roles: fam.roles, ...(source !== 'unknown' ? { source } : {}) })),
    states: f.states.slice(0, MAX_AUTHOR_STATES),
    contrastFixes: contrastFixes(f.accessibility.contrast),
    sections: optionalSections(base),
    coverage: { sheets: f.coverage.sheets, blockedSheets: f.coverage.blockedSheets },
  };
}
