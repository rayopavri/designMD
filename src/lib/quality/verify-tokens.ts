/**
 * Gate 1: checks extracted tokens against the page screenshot with Jev and
 * corrects the ones the screenshot clearly contradicts.
 *
 * Only judgments a screenshot settles are asked: which colour fills the main
 * call-to-action, whether the page is light or dark, and how round the main
 * button's corners are. Each Choice is asked twice with its options reversed
 * (Jev leans toward the first option); a change needs both orderings to agree
 * with high probability. Candidate colours go to Jev as names, never hex.
 */
import type { ExtractedBrand } from '@/lib/ai/gemini';
import { contrastRatio, parseHex } from '@/lib/generator/color-utils';
import { colorName } from './color-names';
import type { JevClient, JevQuestion } from './jev-client';

export const MIN_AGREE_PROB = 0.6;
export const MIN_THEME_PROB = 0.8;
const SOLID_BUTTON_MIN = 0.7;

export type TokenChange =
  | { kind: 'primary-color'; from: string; to: string; toName: string; source: string }
  | { kind: 'on-primary-color'; from: string; to: string }
  | { kind: 'dark-mode'; to: boolean }
  | { kind: 'button-radius'; component: string; from: string | undefined; to: string };

export interface TokenCheckReport {
  model: string;
  inputTokens: number;
  answers: Record<string, unknown>;
  changes: TokenChange[];
}

type BrandTokens = Pick<ExtractedBrand, 'colors' | 'designStyles' | 'components' | 'rounded'>;

const CORNERS: Record<string, { text: string; min: number; max: number }> = {
  square: { text: 'Square corners with no visible rounding', min: 0, max: 1 },
  slightly_rounded: { text: 'Slightly rounded corners, a small radius around 2 to 6 pixels', min: 2, max: 6 },
  rounded: { text: 'Clearly rounded corners, a radius around 8 to 16 pixels', min: 7, max: 20 },
  pill: { text: 'Fully rounded ends, a pill or capsule shape', min: 21, max: Infinity },
};

interface Candidate {
  key: string;
  hex: string;
  name: string;
  source: string;
}

/** Palette colours first, then page colours, one option per distinct name. */
export function colorCandidates(brand: BrandTokens, pageHexes: string[] = []): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set<string>();
  const add = (hex: string, source: string) => {
    if (!parseHex(hex)) return;
    const name = colorName(hex);
    if (seen.has(name) || out.length >= 10) return;
    seen.add(name);
    out.push({ key: name.replace(/[^a-z]+/g, '_'), hex: hex.toUpperCase(), name, source });
  };
  for (const c of brand.colors) add(c.hex, `colors.${c.name}`);
  for (const h of pageHexes.slice(0, 8)) add(h.startsWith('#') ? h : `#${h}`, 'page css');
  return out;
}

const reversed = <T>(o: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(o).reverse());

/** Px value of a rounded token value like "8px", "0.5rem", "9999px". */
export function radiusPx(value: string | undefined): number | null {
  if (!value) return null;
  const m = /^\s*([\d.]+)\s*(px|rem|em)?\s*$/.exec(value);
  if (!m) return null;
  const n = Number(m[1]);
  return m[2] === 'rem' || m[2] === 'em' ? n * 16 : n;
}

export function buildTokenQuestions(candidates: Candidate[]): Record<string, JevQuestion> {
  const colorCriteria = Object.fromEntries(candidates.map((c) => [c.key, `A ${c.name} fill`]));
  const theme = {
    light: 'The page background behind the navigation and text is white or light',
    dark: 'The page background behind the navigation and text is black or dark',
    mixed: 'Large light areas and large dark or coloured areas in roughly equal measure',
  };
  const themeQ = 'What colour is the page background behind the navigation and text in `screenshot`, ignoring photos and videos?';
  const corners = Object.fromEntries(Object.entries(CORNERS).map(([k, v]) => [k, v.text]));
  const cta = 'Which colour fills the main call-to-action button in `screenshot`?';
  const corner = 'What are the corners of the main call-to-action button in `screenshot` like?';
  return {
    has_solid_button: {
      type: 'noul',
      instructions: 'Does `screenshot` show a call-to-action button filled with a solid colour?',
    },
    cta_color: { type: 'choice', instructions: cta, criteria: colorCriteria },
    cta_color_rev: { type: 'choice', instructions: cta, criteria: reversed(colorCriteria) },
    theme: { type: 'choice', instructions: themeQ, criteria: theme },
    theme_rev: { type: 'choice', instructions: themeQ, criteria: reversed(theme) },
    button_corners: { type: 'choice', instructions: corner, criteria: corners },
    button_corners_rev: { type: 'choice', instructions: corner, criteria: reversed(corners) },
  };
}

type ChoiceAnswer = { type: 'choice'; choice: string; probabilities: Record<string, number> };

/** The option both orderings pick, with its lower probability, or null. */
function agreed(a: unknown, b: unknown): { choice: string; p: number } | null {
  const x = a as ChoiceAnswer | undefined;
  const y = b as ChoiceAnswer | undefined;
  if (x?.type !== 'choice' || y?.type !== 'choice' || x.choice !== y.choice) return null;
  return { choice: x.choice, p: Math.min(x.probabilities[x.choice] ?? 0, y.probabilities[y.choice] ?? 0) };
}

export function decideChanges(
  brand: BrandTokens,
  candidates: Candidate[],
  answers: Record<string, unknown>,
): TokenChange[] {
  const changes: TokenChange[] = [];

  // Primary colour.
  const solid = (answers.has_solid_button as { noul?: number } | undefined)?.noul ?? 0;
  const cta = agreed(answers.cta_color, answers.cta_color_rev);
  const primary = brand.colors.find((c) => c.name === 'primary');
  const theme = agreed(answers.theme, answers.theme_rev);
  const pageIsLight = theme?.choice === 'light' && theme.p >= MIN_THEME_PROB;
  if (primary && cta && solid >= SOLID_BUTTON_MIN && cta.p >= MIN_AGREE_PROB) {
    const pick = candidates.find((c) => c.key === cta.choice);
    // A white button on a dark page is the usual inverse CTA, not the brand
    // colour: it would also collide with on-surface / on-primary.
    // Only a clearly light page can make a light button the primary.
    const inverseCta = Boolean(pick && isLight(pick.hex) && !pageIsLight);
    if (pick && !inverseCta && colorName(primary.hex) !== pick.name) {
      changes.push({ kind: 'primary-color', from: primary.hex, to: pick.hex, toName: pick.name, source: pick.source });
      const onPrimary = brand.colors.find((c) => c.name === 'on-primary');
      if (onPrimary && (contrastRatio(pick.hex, onPrimary.hex) ?? 0) < 4.5) {
        const best = (contrastRatio(pick.hex, '#FFFFFF') ?? 0) >= (contrastRatio(pick.hex, '#111111') ?? 0) ? '#FFFFFF' : '#111111';
        if (best !== onPrimary.hex.toUpperCase()) changes.push({ kind: 'on-primary-color', from: onPrimary.hex, to: best });
      }
    }
  }

  // Light / dark ("mixed" changes nothing).
  if (theme && theme.p >= MIN_THEME_PROB && theme.choice !== 'mixed') {
    const isDark = brand.designStyles.includes('dark-mode');
    if ((theme.choice === 'dark') !== isDark) changes.push({ kind: 'dark-mode', to: theme.choice === 'dark' });
  }

  // Main button corners.
  const corners = agreed(answers.button_corners, answers.button_corners_rev);
  const button = brand.components.find((c) => c.name === 'button-primary') ?? brand.components.find((c) => c.name.startsWith('button'));
  if (button && corners && solid >= SOLID_BUTTON_MIN && corners.p >= MIN_AGREE_PROB) {
    const range = CORNERS[corners.choice];
    const current = resolveRadius(brand, button.rounded);
    if (range && (current === null || current < range.min || current > range.max)) {
      const fit = brand.rounded
        .map((r) => ({ r, px: radiusPx(r.value) }))
        .filter((x): x is { r: (typeof brand.rounded)[number]; px: number } => x.px !== null && x.px >= range.min && x.px <= range.max)
        .sort((a, b) => a.px - b.px)[0];
      if (fit) changes.push({ kind: 'button-radius', component: button.name, from: button.rounded, to: `{rounded.${fit.r.name}}` });
    }
  }
  return changes;
}

function isLight(hex: string): boolean {
  const name = colorName(hex);
  return name === 'white' || name === 'near-white' || name.startsWith('light') || name.startsWith('very light');
}

function resolveRadius(brand: BrandTokens, ref: string | undefined): number | null {
  if (!ref) return null;
  const m = /^\{rounded\.([^}]+)\}$/.exec(ref.trim());
  if (m) return radiusPx(brand.rounded.find((r) => r.name === m[1])?.value);
  return radiusPx(ref);
}

/** Returns a new brand with the changes applied. */
export function applyTokenChanges<T extends BrandTokens>(brand: T, changes: TokenChange[]): T {
  let next: T = { ...brand };
  for (const ch of changes) {
    if (ch.kind === 'primary-color') {
      next = {
        ...next,
        colors: next.colors.map((c) => (c.name === 'primary' ? { ...c, hex: ch.to, confidence: 'observed' as const } : c)),
      };
    } else if (ch.kind === 'on-primary-color') {
      next = { ...next, colors: next.colors.map((c) => (c.name === 'on-primary' ? { ...c, hex: ch.to } : c)) };
    } else if (ch.kind === 'dark-mode') {
      const rest = next.designStyles.filter((s) => s !== 'dark-mode');
      next = { ...next, designStyles: ch.to ? [...rest, 'dark-mode'] : rest };
    } else if (ch.kind === 'button-radius') {
      next = { ...next, components: next.components.map((c) => (c.name === ch.component ? { ...c, rounded: ch.to } : c)) };
    }
  }
  return next;
}

/** PNG/JPEG/WebP bytes → a JPEG Jev accepts (each side 280–1568 px). */
export async function prepareScreenshot(bytes: Uint8Array): Promise<Buffer> {
  const sharp = (await import('sharp')).default;
  const meta = await sharp(bytes).metadata();
  const w = meta.width ?? 0;
  const h = meta.height ?? 0;
  if (!w || !h) throw new Error('screenshot has no dimensions');
  // Longest side ≤ 1568, shortest side ≥ 280 (Jev's limits); keep aspect.
  let scale = Math.min(1, 1568 / Math.max(w, h));
  if (Math.min(w, h) * scale < 280) scale = 280 / Math.min(w, h);
  const width = Math.min(1568, Math.max(280, Math.round(w * scale)));
  const height = Math.min(1568, Math.max(280, Math.round(h * scale)));
  return sharp(bytes)
    .rotate()
    .resize({ width, height, fit: 'fill' })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 85, progressive: false })
    .toBuffer();
}

export async function verifyTokens(input: {
  client: JevClient;
  brand: BrandTokens;
  screenshotJpeg: Buffer;
  pageHexes?: string[];
}): Promise<TokenCheckReport> {
  const candidates = colorCandidates(input.brand, input.pageHexes);
  const ref = `img-${crypto.randomUUID()}`;
  const res = await input.client.systemOne({
    state: { screenshot: ref },
    assets: { [ref]: { type: 'image', format: 'jpg', data_base64: input.screenshotJpeg.toString('base64') } },
    questions: buildTokenQuestions(candidates),
  });
  return {
    model: res.model,
    inputTokens: res.usage?.input_tokens ?? 0,
    answers: res.answers,
    changes: decideChanges(input.brand, candidates, res.answers),
  };
}
