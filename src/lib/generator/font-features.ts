/**
 * Carries measured OpenType features (`font-feature-settings`) onto the
 * extracted typography tokens, and adds a tabular-numbers level when the page
 * sets numbers with `tnum`. Stylistic sets such as `ss01` and tabular figures
 * are a large part of how a brand's type feels, and an agent only reproduces
 * them if the tokens say so. Pure: measurement in, brand out.
 */
import type { ExtractedBrand, ExtractedTypography } from '@/lib/ai/gemini';
import type { PageMeasurement } from './measure-page';

/** Characters of `tnum` text needed before a tabular level is added. */
export const MIN_TNUM_CHARS = 150;
/** Share of a token's matched text that must use the same features. */
const MIN_FEATURE_SHARE = 0.5;

const familyKey = (f: string) => f.split(',')[0].replace(/["']/g, '').trim().toLowerCase();

function sizePx(v: string | undefined): number | null {
  const m = /^(-?\d*\.?\d+)(px|rem|em)?$/i.exec(String(v ?? '').trim());
  if (!m) return null;
  const n = Number(m[1]);
  return m[2] && m[2].toLowerCase() !== 'px' ? n * 16 : n;
}

/** `"ss01", "tnum" 1, "liga" 0` → `'ss01', 'tnum'`: features switched on, in CSS form
 *  (single quotes, so the YAML stays readable). */
export function normalizeFeatures(raw: string | undefined): string {
  if (!raw || raw === 'normal') return '';
  const on = raw
    .split(',')
    .map((p) => p.trim())
    .map((p) => /^["']?([a-z0-9]{4})["']?(?:\s+(\S+))?$/i.exec(p))
    .filter((m): m is RegExpExecArray => Boolean(m) && !/^(0|off)$/i.test(m![2] ?? ''))
    .map((m) => `'${m[1].toLowerCase()}'`);
  return [...new Set(on)].join(', ');
}

export function applyFontFeatures(brand: ExtractedBrand, m: PageMeasurement | null | undefined): ExtractedBrand {
  const groups = (m?.typography ?? []).map((g) => ({ ...g, features: normalizeFeatures(g.features) }));
  if (groups.length === 0 || !groups.some((g) => g.features)) return brand;

  const typography: ExtractedTypography[] = brand.typography.map((t) => {
    if (t.fontFeature) return t;
    const size = sizePx(t.fontSize);
    if (size === null) return t;
    const matched = groups.filter((g) => familyKey(g.family) === familyKey(t.fontFamily) && Math.abs(g.size - size) <= 0.5);
    const total = matched.reduce((n, g) => n + g.chars, 0);
    if (total === 0) return t;
    const byFeatures = new Map<string, number>();
    for (const g of matched) if (g.features) byFeatures.set(g.features, (byFeatures.get(g.features) ?? 0) + g.chars);
    const best = [...byFeatures.entries()].sort((a, b) => b[1] - a[1])[0];
    return best && best[1] / total >= MIN_FEATURE_SHARE ? { ...t, fontFeature: best[0] } : t;
  });

  const tnumGroups = groups.filter((g) => /'tnum'/.test(g.features)).sort((a, b) => b.chars - a.chars);
  const tnumChars = tnumGroups.reduce((n, g) => n + g.chars, 0);
  const hasTabular = typography.some((t) => /tnum/.test(t.fontFeature ?? ''));
  if (tnumChars >= MIN_TNUM_CHARS && !hasTabular && !typography.some((t) => t.name === 'numeric-tabular')) {
    const g = tnumGroups[0];
    const lh = /^\d*\.?\d+(px)?$/.test(g.lh) ? g.lh : undefined;
    typography.push({
      name: 'numeric-tabular',
      fontFamily: g.family,
      fontSize: `${g.size}px`,
      fontWeight: g.weight,
      ...(lh ? { lineHeight: lh } : {}),
      fontFeature: g.features,
      rationale: `Tabular figures for numbers that line up: prices, tables, stats and counters (${tnumChars} characters on the page use them).`,
      confidence: 'observed',
    });
  }
  return { ...brand, typography };
}
