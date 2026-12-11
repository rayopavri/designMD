/**
 * Shrinks the evidence we send to the extraction model to the parts it uses.
 *
 * Every field here is read by the extraction prompt (see SYSTEM_PROMPT in
 * gemini.ts); asset URLs, nulls and empty objects are not, and they cost
 * tokens on every generation.
 */
import { ThinkingLevel } from '@google/genai';
import type { FirecrawlBranding } from '@/lib/ai/firecrawl';

/** Top-level branding keys the extraction prompt maps to tokens or prose. */
const BRANDING_KEYS = [
  'colorScheme',
  'brandName',
  'colors',
  'fonts',
  'typography',
  'spacing',
  'components',
  'icons',
  'animations',
  'layout',
  'tone',
  'personality',
] as const;

/** Strings the model can't use as a design value: asset links and inline data. */
const UNUSABLE_STRING = /^(?:https?:|data:|blob:|\/\/)/i;
const MAX_STRING = 300;

/** Drops nulls, empty strings/objects/arrays, asset URLs and oversized strings. */
function prune(value: unknown, depth = 0): unknown {
  if (value == null) return undefined;
  if (typeof value === 'string') {
    const s = value.trim();
    if (!s || UNUSABLE_STRING.test(s) || s.length > MAX_STRING) return undefined;
    return s;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'boolean') return value;
  if (depth > 6) return undefined;
  if (Array.isArray(value)) {
    const items = value.map((v) => prune(v, depth + 1)).filter((v) => v !== undefined);
    return items.length ? items : undefined;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const p = prune(v, depth + 1);
      if (p !== undefined) out[k] = p;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return undefined;
}

/**
 * The branding profile reduced to what the extraction prompt reads. Logo,
 * favicon and OG image URLs go: the logo is handled separately
 * (scrapeUrlOnce → brandLogoUrl) and the model can't open links.
 */
export function compactBranding(branding: FirecrawlBranding | null | undefined): Record<string, unknown> | null {
  if (!branding) return null;
  const picked: Record<string, unknown> = {};
  for (const key of BRANDING_KEYS) picked[key] = branding[key];
  return (prune(picked) as Record<string, unknown> | undefined) ?? null;
}

export type ExtractThinking = 'minimal' | 'low' | 'medium' | 'high';

const THINKING_LEVELS: Record<ExtractThinking, ThinkingLevel> = {
  minimal: ThinkingLevel.MINIMAL,
  low: ThinkingLevel.LOW,
  medium: ThinkingLevel.MEDIUM,
  high: ThinkingLevel.HIGH,
};

/**
 * Thinking config for the extraction calls. Unset keeps the model's default,
 * which is what production ran before this setting existed; choose a level
 * only after `pnpm bench` shows it holds the quality score.
 */
export function extractThinkingConfig(
  level: ExtractThinking | undefined,
): { thinkingConfig: { thinkingLevel: ThinkingLevel } } | Record<string, never> {
  return level ? { thinkingConfig: { thinkingLevel: THINKING_LEVELS[level] } } : {};
}
