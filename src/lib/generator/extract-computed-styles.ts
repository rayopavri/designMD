/**
 * Computed-style extraction from scraped HTML.
 *
 * Reads CSS custom properties, inline styles, and class names off the
 * rendered HTML to produce a deterministic snapshot of the brand's
 * actual design tokens — independent of the text content.
 *
 * Returned to the Sonnet design.md generator as structured ground
 * truth, alongside the AI vision extraction. This is the closest we
 * can get to Stitch's DOM & CSS extraction stage without a real
 * headless browser inspection.
 */
import { parse, type HTMLElement } from 'node-html-parser';
import { tallyHexes } from './color-utils';

export interface ComputedStyleSnapshot {
  /** Design-value custom properties, var() chains resolved, capped (selectCssVariables). */
  cssVariables: Record<string, string>;
  /** Most frequently used hex colors across all CSS we could see. */
  dominantHexes: string[];
  /** Top tailwind-shaped class names (e.g. "bg-slate-900", "text-blue-500"). */
  tailwindClassesByCategory: {
    colors: string[];
    spacing: string[];
    typography: string[];
    radius: string[];
    shadow: string[];
  };
  /** Font families discovered in font-family declarations. */
  fontFamilies: string[];
  /** Number of bytes of CSS we parsed. Useful for the reviewer to gauge confidence. */
  cssBytesAnalysed: number;
}

const CSS_VAR_RE = /--([a-zA-Z0-9_-]+)\s*:\s*([^;{}]+?)\s*(?:;|\})/g;
const FONT_FAMILY_RE = /font-family\s*:\s*([^;}]+)/gi;

const TAILWIND_PREFIXES = {
  colors: /^(bg|text|border|ring|fill|stroke|from|to|via)-/,
  spacing: /^(p[trblxy]?|m[trblxy]?|gap|space-[xy])-/,
  typography: /^(text-(?:xs|sm|base|lg|xl|[0-9]xl)|font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black)|leading-|tracking-)/,
  radius: /^rounded(-[trblse]+)?(-(?:none|sm|md|lg|xl|2xl|3xl|full))?$/,
  shadow: /^shadow(-(?:none|sm|md|lg|xl|2xl|inner))?$/,
} as const;

export function extractComputedStyles(html: string): ComputedStyleSnapshot {
  const root = parse(html);

  // 1. Concatenate every CSS source we can see (style blocks + inline).
  const styleBlocks = root.querySelectorAll('style').map((s) => s.textContent);
  // The last declaration in a style attribute often has no semicolon. Close it,
  // or its value runs on into the next element's styles.
  const inlineStyles = root.querySelectorAll('[style]').map((el: HTMLElement) => `${el.getAttribute('style') ?? ''};`);
  const allCss = [...styleBlocks, ...inlineStyles].join('\n');

  // 2. CSS custom properties (--*), resolved and reduced to design values.
  const rawVariables: Record<string, string> = {};
  for (const m of allCss.matchAll(CSS_VAR_RE)) {
    const name = m[1].trim();
    const value = m[2].trim();
    if (value && !rawVariables[name]) {
      rawVariables[name] = value;
    }
  }
  const cssVariables = selectCssVariables(rawVariables);

  // 3. Dominant hex colors by frequency across all CSS.
  const tallies = tallyHexes(allCss);
  const dominantHexes = Object.entries(tallies)
    .sort(([, a], [, b]) => b - a)
    .slice(0, 8)
    .map(([hex]) => hex);

  // 4. Font families from font-family declarations.
  const fontSet = new Set<string>();
  for (const m of allCss.matchAll(FONT_FAMILY_RE)) {
    for (const family of m[1].split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, ''))) {
      if (family && !family.startsWith('var(') && family.length < 40) {
        fontSet.add(family);
      }
    }
  }

  // 5. Tailwind-shaped class names from class= attributes.
  const allClasses = collectAllClassNames(root);
  const tailwindClassesByCategory = bucketTailwindClasses(allClasses);

  return {
    cssVariables,
    dominantHexes,
    tailwindClassesByCategory,
    fontFamilies: Array.from(fontSet).slice(0, 6),
    cssBytesAnalysed: allCss.length,
  };
}

function collectAllClassNames(root: HTMLElement): string[] {
  const tally: Record<string, number> = {};
  for (const el of root.querySelectorAll('[class]')) {
    const cls = el.getAttribute('class') ?? '';
    for (const c of cls.split(/\s+/)) {
      if (!c || c.length > 40) continue;
      tally[c] = (tally[c] ?? 0) + 1;
    }
  }
  return Object.entries(tally)
    .sort(([, a], [, b]) => b - a)
    .map(([c]) => c);
}

function bucketTailwindClasses(classes: string[]): ComputedStyleSnapshot['tailwindClassesByCategory'] {
  const colors: string[] = [];
  const spacing: string[] = [];
  const typography: string[] = [];
  const radius: string[] = [];
  const shadow: string[] = [];

  for (const c of classes) {
    if (TAILWIND_PREFIXES.colors.test(c)) colors.push(c);
    else if (TAILWIND_PREFIXES.spacing.test(c)) spacing.push(c);
    else if (TAILWIND_PREFIXES.typography.test(c)) typography.push(c);
    else if (TAILWIND_PREFIXES.radius.test(c)) radius.push(c);
    else if (TAILWIND_PREFIXES.shadow.test(c)) shadow.push(c);
  }

  return {
    colors: colors.slice(0, 12),
    spacing: spacing.slice(0, 12),
    typography: typography.slice(0, 12),
    radius: radius.slice(0, 8),
    shadow: shadow.slice(0, 8),
  };
}

// ─── CSS variable selection ──────────────────────────────────
//
// Design-system CSS can declare hundreds of custom properties (Tailwind v4
// emits its whole theme; frameworks add internal plumbing). The extraction
// model only needs the ones holding design values, with their real values.

/** Most variables we pass on. Semantic names are kept first. */
export const MAX_CSS_VARIABLES = 80;
const MAX_VALUE_LENGTH = 120;

/** Framework plumbing that never holds a brand decision. */
const INTERNAL_VARIABLE = /^(?:tw-|webkit-|moz-|ms-|swiper-|toastify-|rdp-|wp--preset--(?:gradient|duotone))/i;

/** Names that say what the value is for; these sort first when we must cap. */
const SEMANTIC_NAME =
  /color|colour|primary|secondary|accent|brand|background|bg|foreground|fg|surface|text|border|ring|muted|destructive|error|success|warning|radius|rounded|font|shadow|elevation|spacing|space|gap|ease|easing|duration|transition/i;

const COLOR_VALUE = /^(?:#[0-9a-f]{3,8}|(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb|color)\(.+\))$/i;
/** shadcn-style bare channels, e.g. "222.2 84% 4.9%" or "0 0% 100%". */
const BARE_CHANNELS = /^-?\d+(?:\.\d+)?(?:deg)?\s+-?\d+(?:\.\d+)?%\s+-?\d+(?:\.\d+)?%(?:\s*\/\s*[\d.]+%?)?$/;
const LENGTH_VALUE = /^-?\d*\.?\d+(?:px|rem|em|%|vw|vh|ch)$|^0$/i;
const FUNCTION_VALUE = /^(?:clamp|calc|min|max|cubic-bezier|steps)\(.+\)$/i;
const TIME_VALUE = /^\d*\.?\d+m?s$/i;
const SHADOW_VALUE = /\d+(?:px|rem)\s+[^,]*\d+(?:px|rem)/i;
const FONT_STACK = /,|["']|^(?:serif|sans-serif|monospace|system-ui|ui-sans-serif|ui-serif|ui-monospace)$/i;
const SINGLE_FONT_NAME = /^\p{L}[\p{L}\p{N} -]{1,40}$/u;
const FONT_WEIGHT_OR_RATIO = /^\d{3}$|^\d*\.\d+$|^[1-3]$/;

function isDesignValue(name: string, value: string): boolean {
  if (value.length > MAX_VALUE_LENGTH) return false;
  if (/url\(|var\(/i.test(value)) return false;
  if (COLOR_VALUE.test(value) || BARE_CHANNELS.test(value)) return true;
  if (LENGTH_VALUE.test(value) || FUNCTION_VALUE.test(value) || TIME_VALUE.test(value)) return true;
  if (/shadow|elevation/i.test(name) && SHADOW_VALUE.test(value)) return true;
  if (/font|family/i.test(name) && (FONT_STACK.test(value) || SINGLE_FONT_NAME.test(value))) return true;
  if (/weight|leading|line-height|ratio|scale/i.test(name) && FONT_WEIGHT_OR_RATIO.test(value)) return true;
  return false;
}

const VAR_REFERENCE = /var\(\s*--([a-zA-Z0-9_-]+)\s*(?:,\s*([^()]*))?\)/g;
/** Longest chain of variables, and of nested fallbacks, that is followed. */
const MAX_VAR_DEPTH = 32;
/** No design value is near this long; past it a value is only growing. */
const MAX_RESOLVED_LENGTH = 2_000;

/**
 * Follows var(--x, fallback) references through `vars`. Leaves a reference as
 * is when it is missing or circular, so the value is filtered out after.
 *
 * Page CSS is untrusted input. Variables that refer to themselves or each
 * other several times (elevenlabs.io, 2026-12-29) used to be substituted into
 * themselves until the server ran out of memory, which also killed the other
 * runs on it. So each variable is resolved once (`cache`), a reference back to
 * one still being resolved (`active`) is never expanded, and length is capped.
 */
export function resolveCssVariable(
  value: string,
  vars: Record<string, string>,
  cache: Map<string, string | null> = new Map(),
  active: Set<string> = new Set(),
): string {
  let current = value;
  // More than one pass only for nested fallbacks: var(--a, var(--b)).
  for (let pass = 0; pass < MAX_VAR_DEPTH && current.includes('var('); pass += 1) {
    const next = current.replace(VAR_REFERENCE, (whole, ref: string, fallback?: string) => {
      if (vars[ref] === undefined) return fallback?.trim() ? fallback.trim() : whole;
      return resolveReference(ref, vars, cache, active) ?? whole;
    });
    if (next === current) break;
    if (next.length > MAX_RESOLVED_LENGTH) return value;
    current = next;
  }
  return current;
}

/** The variable's final value, or null when it can't be fully resolved. */
function resolveReference(
  ref: string,
  vars: Record<string, string>,
  cache: Map<string, string | null>,
  active: Set<string>,
): string | null {
  const cached = cache.get(ref);
  if (cached !== undefined) return cached;
  if (active.has(ref) || active.size >= MAX_VAR_DEPTH) return null;
  active.add(ref);
  const resolved = resolveCssVariable(vars[ref], vars, cache, active);
  active.delete(ref);
  const result = resolved.includes('var(') ? null : resolved;
  cache.set(ref, result);
  return result;
}

/**
 * Resolved design-value variables, semantic names first, capped at `max`.
 * Values that still contain var() after resolution, URLs and framework
 * internals are dropped.
 */
export function selectCssVariables(
  raw: Record<string, string>,
  max = MAX_CSS_VARIABLES,
): Record<string, string> {
  const semantic: Array<[string, string]> = [];
  const other: Array<[string, string]> = [];
  const cache = new Map<string, string | null>();
  for (const [name, value] of Object.entries(raw)) {
    if (INTERNAL_VARIABLE.test(name)) continue;
    const resolved = resolveCssVariable(value, raw, cache).replace(/\s+/g, ' ').trim();
    if (!resolved || !isDesignValue(name, resolved)) continue;
    (SEMANTIC_NAME.test(name) ? semantic : other).push([name, resolved]);
  }
  return Object.fromEntries([...semantic, ...other].slice(0, max));
}
