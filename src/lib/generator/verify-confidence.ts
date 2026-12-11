/**
 * Checks the extraction model's confidence labels against what was measured.
 *
 * The model marks each token `observed` (from CSS/branding) or `inferred`
 * (a visual guess or a synthesised scale step). It cannot check itself. With
 * a browser measurement we can: a value found in the rendered page, the CSS
 * variables or Firecrawl branding becomes `observed`; a value labelled
 * `observed` that appears nowhere becomes `inferred`. The DESIGN.md marks
 * inferred tokens, so this keeps that marking honest.
 *
 * Only colours, typography, radius and spacing are checked: their values can
 * be compared directly. Without a measurement the brand is returned unchanged.
 */
import type { ExtractedBrand, ExtractionConfidence } from '@/lib/ai/gemini';
import type { FirecrawlBranding } from '@/lib/ai/firecrawl';
import type { ComputedStyleSnapshot } from './extract-computed-styles';
import { deltaE } from './measure-analysis';
import type { PageMeasurement } from './measure-page';

export interface TokenEvidence {
  hexes: string[];
  families: string[];
  sizes: number[];
  radii: number[];
  fullRadius: boolean;
  spacing: number[];
}

const HEX = /#[0-9a-f]{6}\b/gi;
const FULL_RADIUS_PX = 999;

/** "16px" → 16, "1rem"/"1em" → 16, "9999px" → 9999. Null for anything else. */
export function toPx(value: string | undefined | null): number | null {
  const m = /^\s*(-?\d*\.?\d+)\s*(px|rem|em)?\s*$/i.exec(value ?? '');
  if (!m) return null;
  const n = parseFloat(m[1]);
  return m[2] && /r?em/i.test(m[2]) ? n * 16 : n;
}

const normFamily = (f: string) => f.split(',')[0].replace(/["']/g, '').trim().toLowerCase();

/** Collects every value the page itself shows or declares. */
export function collectEvidence(input: {
  measurement: PageMeasurement;
  computed?: ComputedStyleSnapshot | null;
  branding?: FirecrawlBranding | null;
}): TokenEvidence {
  const { measurement: m, computed, branding } = input;
  const hexes = new Set<string>();
  const addHexes = (text: string) => (text.match(HEX) ?? []).forEach((h) => hexes.add(h.toUpperCase()));

  for (const c of m.colors ?? []) hexes.add(c.hex.toUpperCase());
  if (m.pageBg) hexes.add(m.pageBg.toUpperCase());
  for (const s of m.css?.states ?? []) addHexes(Object.values(s.decl).join(' '));
  for (const v of Object.values(computed?.cssVariables ?? {})) addHexes(v);
  if (branding?.colors) addHexes(Object.values(branding.colors).join(' '));
  if (branding?.components) addHexes(JSON.stringify(branding.components));

  const families = new Set<string>();
  for (const t of m.typography ?? []) families.add(normFamily(t.family));
  for (const f of m.fontsLoaded ?? []) families.add(normFamily(f.family));
  for (const f of computed?.fontFamilies ?? []) families.add(normFamily(f));
  for (const f of branding?.fonts ?? []) if (f.family) families.add(normFamily(f.family));
  for (const f of Object.values(branding?.typography?.fontFamilies ?? {})) if (f) families.add(normFamily(f));

  const sizes = new Set<number>((m.typography ?? []).map((t) => t.size));

  const radii = new Set<number>();
  let fullRadius = false;
  for (const values of Object.values(m.radius ?? {})) {
    for (const k of Object.keys(values)) {
      if (k === 'full') fullRadius = true;
      const px = toPx(k);
      if (px !== null) (px >= FULL_RADIUS_PX ? (fullRadius = true) : radii.add(px));
    }
  }
  for (const [name, value] of Object.entries(computed?.cssVariables ?? {})) {
    if (!/radius|rounded/i.test(name)) continue;
    const px = toPx(value);
    if (px !== null) (px >= FULL_RADIUS_PX ? (fullRadius = true) : radii.add(px));
  }

  const spacing = new Set<number>(Object.keys(m.spacing ?? {}).map(Number).filter((n) => n > 0));
  for (const [name, value] of Object.entries(computed?.cssVariables ?? {})) {
    if (!/spac|gap|gutter/i.test(name)) continue;
    const px = toPx(value);
    if (px !== null && px > 0) spacing.add(px);
  }

  return {
    hexes: [...hexes],
    families: [...families].filter(Boolean),
    sizes: [...sizes],
    radii: [...radii],
    fullRadius,
    spacing: [...spacing],
  };
}

const near = (values: number[], px: number, tolerance = 0.5) => values.some((v) => Math.abs(v - px) <= tolerance);

function relabel<T extends { confidence?: ExtractionConfidence }>(
  token: T,
  found: boolean,
  counts: { upgraded: number; downgraded: number },
): T {
  if (found && token.confidence !== 'observed') {
    counts.upgraded++;
    return { ...token, confidence: 'observed' };
  }
  if (!found && token.confidence === 'observed') {
    counts.downgraded++;
    return { ...token, confidence: 'inferred' };
  }
  return token;
}

export function verifyConfidence(
  brand: ExtractedBrand,
  evidence: TokenEvidence,
): { brand: ExtractedBrand; upgraded: number; downgraded: number } {
  const counts = { upgraded: 0, downgraded: 0 };

  const colors = brand.colors.map((c) =>
    relabel(c, evidence.hexes.some((h) => deltaE(h, c.hex) < 2), counts),
  );

  const typography = brand.typography.map((t) => {
    const familyFound = evidence.families.includes(normFamily(t.fontFamily));
    const px = toPx(t.fontSize);
    const sizeFound = px === null || near(evidence.sizes, px);
    return relabel(t, familyFound && sizeFound, counts);
  });

  const rounded = brand.rounded.map((r) => {
    const px = toPx(r.value);
    if (px === null) return r;
    return relabel(r, px >= FULL_RADIUS_PX ? evidence.fullRadius : px === 0 || near(evidence.radii, px), counts);
  });

  const spacing = brand.spacing.map((s) => {
    const px = toPx(s.value);
    if (px === null) return s;
    return relabel(s, near(evidence.spacing, px), counts);
  });

  return { brand: { ...brand, colors, typography, rounded, spacing }, ...counts };
}
