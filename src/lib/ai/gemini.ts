/**
 * Gemini 3.1 Flash-Lite extraction — canonical design.md spec aligned.
 *
 * Produces structured tokens whose shape closely mirrors the official
 * @google/design.md schema, plus prose for each canonical section
 * (Overview, Colors, Typography, Layout, Elevation & Depth, Shapes,
 * Components, Do's and Don'ts).
 *
 * Sonnet later turns this JSON into a canonical DESIGN.md file (YAML
 * front-matter + markdown body).
 *
 * Inputs (multi-modal):
 *   - scraped markdown
 *   - rendered screenshot (image via inlineData)
 *   - computed-style snapshot (CSS vars, dominant hexes, tailwind classes)
 */
import { createHash } from 'node:crypto';
import {
  GoogleGenAI,
  ThinkingLevel,
  Type,
  type Schema,
  type Part,
} from '@google/genai';
import { env } from '@/lib/env';
import type { ComputedStyleSnapshot } from '@/lib/generator/extract-computed-styles';
import type { FirecrawlBranding } from '@/lib/ai/firecrawl';
import {
  elevationWeightFor,
  inferElevationScale,
  inferredElevationNote,
} from '@/lib/generator/infer-elevation';
import { perf } from '@/lib/generator/perf-log';
import { openRouterEnabled, openRouterGenerate } from '@/lib/ai/openrouter';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';
import { safeFetchImage } from '@/lib/security/safe-fetch';
import { compactBranding, extractThinkingConfig } from '@/lib/ai/prompt-inputs';
import {
  BUSINESS_PROFILE_PROMPT,
  BUSINESS_TYPES,
  INDUSTRIES,
  PRICING_MODELS,
  sanitizeBusinessProfile,
  type BusinessProfile,
} from '@/lib/ai/business-profile';

let _client: GoogleGenAI | null = null;

function client(): GoogleGenAI {
  if (_client) return _client;
  if (!env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY is not configured');
  _client = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
  return _client;
}

const MODEL = 'gemini-3.1-flash-lite';

// ─── 429 / RESOURCE_EXHAUSTED retry ──────────────────────────
//
// Gemini returns HTTP 429 (status RESOURCE_EXHAUSTED) when a per-minute (RPM)
// or per-day (RPD) quota is hit. RPM spikes are transient and clear within
// seconds, so a short bounded retry recovers the call in place. This is the
// only in-call resilience the Gemini steps have — the pipeline is
// single-provider (no cross-provider fallback), so a bare 429 would otherwise
// fail the whole job. RPD exhaustion won't clear inside our budget, so we cap
// attempts and let the error surface rather than burning the worker's time on a
// doomed retry. When the server includes a RetryInfo.retryDelay we honor it; otherwise
// we use exponential backoff with jitter. Each attempt is invoked via the
// passed factory so it gets a *fresh* AbortSignal (a reused one would already
// be aborted on retry).
const MAX_RATE_LIMIT_RETRIES = 3;
const RATE_LIMIT_BASE_DELAY_MS = 1_000;
const RATE_LIMIT_MAX_DELAY_MS = 16_000;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref());

function isRateLimitError(err: unknown): boolean {
  const status =
    (err as { status?: unknown })?.status ?? (err as { code?: unknown })?.code;
  if (status === 429 || status === 'RESOURCE_EXHAUSTED') return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /\b429\b|RESOURCE_EXHAUSTED|rate.?limit|quota exceeded/i.test(msg);
}

// A 429/RESOURCE_EXHAUSTED that reports depleted prepaid credits (or disabled
// billing) is NOT transient — it won't clear without a human topping up the
// GEMINI_API_KEY's billing in Google AI Studio. Retrying it just burns the
// worker's budget on doomed (still-metered) calls and buries the actionable
// message under a generic failure, so we detect it and fail fast instead of
// treating it like an RPM/RPD spike. Narrow patterns only — transient "Quota
// exceeded" messages must still fall through to the retry path above.
function isBillingExhaustedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /prepayment credit|credits are depleted|enable billing|billing.*(disabled|not enabled)/i.test(
    msg,
  );
}

/** Best-effort parse of the server's RetryInfo.retryDelay (e.g. "12s"), in ms. */
function serverRetryDelayMs(err: unknown): number | null {
  const msg = err instanceof Error ? err.message : String(err);
  const m = msg.match(/retryDelay["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)\s*s/i);
  return m ? Math.ceil(parseFloat(m[1]) * 1000) : null;
}

async function withGeminiRetry<T>(label: string, fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      // Billing exhaustion is permanent until a human acts — surface it loudly
      // and don't waste the worker's budget retrying a doomed call.
      if (isBillingExhaustedError(err)) {
        throw new Error(
          'Gemini API credits depleted — top up the GEMINI_API_KEY billing in ' +
            'Google AI Studio (https://aistudio.google.com) before generating again. ' +
            `Upstream: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      if (!isRateLimitError(err) || attempt >= MAX_RATE_LIMIT_RETRIES) throw err;
      const backoff = Math.min(
        RATE_LIMIT_BASE_DELAY_MS * 2 ** attempt,
        RATE_LIMIT_MAX_DELAY_MS,
      );
      const delayMs =
        serverRetryDelayMs(err) ?? backoff + Math.floor(Math.random() * 250);
      console.warn(
        `[gemini:${label}] 429 rate-limited (attempt ${attempt + 1}/${MAX_RATE_LIMIT_RETRIES}) — retrying in ${delayMs}ms`,
      );
      await sleep(delayMs);
    }
  }
}

// ─── System-instruction cache (Gemini context caching) ───────
//
// Gemini 3.1 Flash-Lite supports explicit context caching: upload a long stable prefix
// once via caches.create() and reference it on subsequent generateContent
// calls. Reads bill at ~1/4 the input-token price and skip re-tokenisation,
// so we save both latency and credits on warm bursts.
//
// In serverless this only pays off when the same Node process handles
// multiple jobs within the cache TTL (e.g. bulk-upload batch mode, dev mode,
// hot Vercel containers reused inside 5 min). One-off cold invocations
// fall through to inline systemInstruction — see fallthrough below.
//
// Minimum cacheable size for gemini-3.1-flash-lite is ~1024 tokens. Shorter
// system prompts will fail caches.create with INVALID_ARGUMENT; we swallow
// that and remember the failure for the rest of the process so we don't
// re-try on every call.

const CACHE_TTL_SECONDS = 300; // 5-min window
const CACHE_TTL_MS = CACHE_TTL_SECONDS * 1_000;
// Refresh ~30s before expiry so an in-flight request doesn't race the TTL.
const CACHE_REFRESH_MARGIN_MS = 30_000;
// Hard cap on the cache-create preflight. caches.create() carries no implicit
// timeout, so an unhealthy caching endpoint (e.g. a model that doesn't support
// context caching) hangs it indefinitely — which defeats the per-request budget
// the generateContent call enforces and rides the worker to its watchdog. On
// timeout we treat it as a cache miss and fall through to inline systemInstruction.
const CACHE_CREATE_TIMEOUT_MS = 8_000;

interface CacheEntry {
  name: string;
  /** Epoch ms at which we created the cache locally. */
  createdAtMs: number;
}

const systemCacheByKey = new Map<string, CacheEntry>();
const failedCacheKeys = new Set<string>();

function cacheKeyFor(model: string, systemInstruction: string): string {
  return createHash('sha256').update(model).update('\0').update(systemInstruction).digest('hex');
}

/**
 * Returns the resource name of a cached system instruction, creating one
 * lazily if absent or expired. Returns null when caching is not viable
 * (system prompt too short, transient API failure) so callers fall back
 * to inline systemInstruction.
 */
async function getCachedSystemInstruction(
  model: string,
  systemInstruction: string,
): Promise<string | null> {
  const key = cacheKeyFor(model, systemInstruction);
  if (failedCacheKeys.has(key)) return null;

  const existing = systemCacheByKey.get(key);
  if (existing && Date.now() - existing.createdAtMs < CACHE_TTL_MS - CACHE_REFRESH_MARGIN_MS) {
    return existing.name;
  }

  try {
    const created = await client().caches.create({
      model,
      config: {
        systemInstruction,
        ttl: `${CACHE_TTL_SECONDS}s`,
        abortSignal: AbortSignal.timeout(CACHE_CREATE_TIMEOUT_MS),
      },
    });
    if (!created.name) {
      failedCacheKeys.add(key);
      return null;
    }
    systemCacheByKey.set(key, { name: created.name, createdAtMs: Date.now() });
    return created.name;
  } catch (err) {
    console.warn(
      `[gemini] system-instruction cache create failed (${safeDiagnosticErrorDetail(err)}) — falling back to inline`,
    );
    failedCacheKeys.add(key);
    return null;
  }
}

// ─── Output schema (Gemini → JSON) ──────────────────────────

/** Token extraction confidence. `observed` = grounded in computed CSS or Firecrawl
 *  branding; `inferred` = visual guess from screenshot only. Undefined when unknown. */
export type ExtractionConfidence = 'observed' | 'inferred';

export interface ExtractedColor {
  /** Token name (kebab-case). Use canonical roles when applicable:
   *  primary, secondary, tertiary, neutral, surface, on-surface, outline, error, etc. */
  name: string;
  /** Uppercase 6-char hex. */
  hex: string;
  /** Where this color is used and why. Becomes prose bullet in Colors section. */
  rationale: string;
  /** Where this color must NOT be used, grounded in what the page shows
   *  (e.g. "Never a large background; only on CTAs"). Optional. */
  boundary?: string;
  confidence?: ExtractionConfidence;
}

export interface ExtractedTypography {
  /** Level name: display-lg, headline-md, body-lg, label-sm, etc. */
  name: string;
  fontFamily: string;
  /** Dimension string (e.g. "16px", "1.5rem"). */
  fontSize: string;
  fontWeight?: number;
  /** Dimension OR unitless multiplier (e.g. "1.5", "24px"). */
  lineHeight?: string;
  letterSpacing?: string;
  /** OpenType features in CSS form (e.g. `'ss01', 'tnum'`), set from the measurement, never by the model. */
  fontFeature?: string;
  /** Plain-language role for this level. */
  rationale: string;
  /** Where this level must NOT be used (e.g. "Never inside cards or tables"). Optional. */
  boundary?: string;
  confidence?: ExtractionConfidence;
}

export interface ExtractedComponent {
  /** Token name (kebab-case): button-primary, card, input-field, etc. */
  name: string;
  backgroundColor?: string; // raw value OR token ref like "{colors.primary}"
  textColor?: string;
  typography?: string;
  rounded?: string;
  padding?: string;
  size?: string;
  height?: string;
  width?: string;
  borderColor?: string; // focus rings, hover/active borders, card borders
  outlineOffset?: string; // focus outline offset ("2px", "4px")
  /** When to use this component, and when to reach for something else instead.
   *  Prose only — never written to the YAML (unknown component properties warn). */
  usage?: string;
  confidence?: ExtractionConfidence;
}

export interface ExtractedScale {
  name: string;
  value: string;
  confidence?: ExtractionConfidence;
}

export interface ExtractedMotion {
  /** Token name (kebab-case): duration-short, easing-standard, etc. */
  name: string;
  /** CSS value string: "150ms", "cubic-bezier(0.4,0,0.2,1)", "ease-in-out" */
  value: string;
  confidence?: ExtractionConfidence;
}

export interface ExtractedElevation {
  /** Token name (kebab-case): sm, md, lg, xl, overlay — or semantic roles (card, dialog, tooltip). */
  name: string;
  /** Full CSS box-shadow value, e.g. "0 1px 3px rgba(0,0,0,0.12), 0 1px 2px rgba(0,0,0,0.24)" */
  value: string;
  confidence?: ExtractionConfidence;
}

/** Voice & content patterns observed on the page. Drives the ## Content Style section. */
export interface ExtractedVoiceAndContent {
  /** CTA wording pattern. Example: "Imperative verbs; sentence case; no exclamation." */
  ctaStyle: string;
  /** Heading tone. Example: "Concrete benefit-led; punchy; no marketing fluff." */
  headingTone: string;
  /** Copy density. Example: "Short scannable paragraphs; generous whitespace; bullet-heavy." */
  copyDensity: string;
}

/** Allowed imagery treatments. `mixed` is the catch-all when the page combines styles. */
export const IMAGERY_TREATMENTS = [
  'photographic',
  'illustrated',
  'isometric',
  'abstract',
  'minimal-icons',
  'mixed',
] as const;
export type ImageryTreatment = (typeof IMAGERY_TREATMENTS)[number];

/** Imagery & icon language observed on the page. Drives the ## Imagery & Icons section. */
export interface ExtractedImageryStyle {
  treatment: ImageryTreatment;
  /** Free-form notes on icon shape, illustration style, photo cropping, logo constraints. */
  notes: string;
}

/** Page structure patterns observable from the scrape. Drives expanded ## Layout section. */
export interface ExtractedPagePatterns {
  /** Section names in observed order, e.g. ["nav", "hero", "social-proof", "features", "pricing", "footer"]. */
  sectionOrder: string[];
  /** Hero pattern description, e.g. "Centred text with asymmetric product screenshot below." */
  heroPattern: string;
  /** Responsive notes, e.g. "Mobile-first; nav collapses to drawer below 768px." */
  responsiveNotes: string;
}

export interface ExtractedBrand {
  /** Brand name as it appears on the site. */
  name: string;
  /** Optional one-line tagline. */
  tagline: string | null;
  /** Short paragraph describing the product. Used for bundle.description (NOT design.md). */
  shortDescription: string;
  /** Two-or-three-sentence brand & style overview. Becomes the ## Overview section. */
  overview: string;
  /** Who uses the product and in what context, as stated or implied by the page copy.
   *  Opens the ## Overview section (the spec says Overview covers target audience). */
  audience?: string;
  /** The single most important job the UI does for that audience. */
  primaryJob?: string;
  /** Two or three adjectives describing the brand voice. */
  brandTone: string;
  /** Colors as an ordered list of role-bound tokens. */
  colors: ExtractedColor[];
  /** Typography levels (display, headline, body, label, etc.). */
  typography: ExtractedTypography[];
  /** Border-radius scale tokens (rounded.sm, rounded.md, ...). */
  rounded: ExtractedScale[];
  /** Spacing scale tokens. */
  spacing: ExtractedScale[];
  /** Components mapped to composite property blocks. */
  components: ExtractedComponent[];
  /** Motion / animation tokens (duration, easing). Optional — omit if unobservable. */
  motion?: ExtractedMotion[];
  /** Shadow / elevation tokens. Always present — minimum sm/md/lg (inferred if not observed). */
  elevation: ExtractedElevation[];
  /** Prose for the ## Layout section. */
  layoutNotes: string;
  /** Prose for the ## Elevation & Depth section. */
  elevationNotes: string;
  /** Prose for the ## Shapes section. */
  shapesNotes: string;
  /** Prose for the ## Do's and Don'ts section — split into lists. */
  dos: string[];
  donts: string[];
  /** Design style tags from a fixed enum (dark-mode, minimal, bold, playful, enterprise, accessible). */
  designStyles: string[];
  /** DB category slug if confident. */
  category: string | null;
  /** Brand voice & content patterns. Optional; drives ## Content Style section. */
  voiceAndContent?: ExtractedVoiceAndContent;
  /** Imagery / icon style. Optional; drives ## Imagery & Icons section. */
  imageryStyle?: ExtractedImageryStyle;
  /** Page structure patterns. Optional; expands ## Layout section. */
  pagePatterns?: ExtractedPagePatterns;
  /** What the business is and sells. Stored on the bundle for search; not in the DESIGN.md. */
  business?: BusinessProfile;
}

const confidenceFieldSchema: Schema = {
  type: Type.STRING,
  enum: ['observed', 'inferred'],
  nullable: true,
};

const colorItemSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    name: { type: Type.STRING },
    hex: { type: Type.STRING },
    rationale: { type: Type.STRING },
    boundary: { type: Type.STRING, nullable: true },
    confidence: confidenceFieldSchema,
  },
  required: ['name', 'hex', 'rationale'],
};

const typographyItemSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    name: { type: Type.STRING },
    fontFamily: { type: Type.STRING },
    fontSize: { type: Type.STRING },
    fontWeight: { type: Type.NUMBER, nullable: true },
    lineHeight: { type: Type.STRING, nullable: true },
    letterSpacing: { type: Type.STRING, nullable: true },
    rationale: { type: Type.STRING },
    boundary: { type: Type.STRING, nullable: true },
    confidence: confidenceFieldSchema,
  },
  required: ['name', 'fontFamily', 'fontSize', 'rationale'],
};

const scaleItemSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    name: { type: Type.STRING },
    value: { type: Type.STRING },
    confidence: confidenceFieldSchema,
  },
  required: ['name', 'value'],
};

const componentItemSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    name: { type: Type.STRING },
    backgroundColor: { type: Type.STRING, nullable: true },
    textColor: { type: Type.STRING, nullable: true },
    typography: { type: Type.STRING, nullable: true },
    rounded: { type: Type.STRING, nullable: true },
    padding: { type: Type.STRING, nullable: true },
    size: { type: Type.STRING, nullable: true },
    height: { type: Type.STRING, nullable: true },
    width: { type: Type.STRING, nullable: true },
    borderColor: { type: Type.STRING, nullable: true },
    outlineOffset: { type: Type.STRING, nullable: true },
    usage: { type: Type.STRING, nullable: true },
    confidence: confidenceFieldSchema,
  },
  required: ['name'],
};

const motionItemSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    name: { type: Type.STRING },
    value: { type: Type.STRING },
    confidence: confidenceFieldSchema,
  },
  required: ['name', 'value'],
};

const elevationItemSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    name: { type: Type.STRING },
    value: { type: Type.STRING },
    confidence: confidenceFieldSchema,
  },
  required: ['name', 'value'],
};

const voiceAndContentSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    ctaStyle: { type: Type.STRING },
    headingTone: { type: Type.STRING },
    copyDensity: { type: Type.STRING },
  },
  required: ['ctaStyle', 'headingTone', 'copyDensity'],
  nullable: true,
};

const imageryStyleSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    treatment: {
      type: Type.STRING,
      enum: [...IMAGERY_TREATMENTS],
    },
    notes: { type: Type.STRING },
  },
  required: ['treatment', 'notes'],
  nullable: true,
};

const pagePatternsSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    sectionOrder: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    heroPattern: { type: Type.STRING },
    responsiveNotes: { type: Type.STRING },
  },
  required: ['sectionOrder', 'heroPattern', 'responsiveNotes'],
  nullable: true,
};

const BUSINESS_PROFILE_SCHEMA: Schema = {
  type: Type.OBJECT,
  nullable: true,
  properties: {
    type: { type: Type.STRING, enum: [...BUSINESS_TYPES] },
    industry: { type: Type.STRING, enum: [...INDUSTRIES] },
    niche: { type: Type.STRING },
    offerings: { type: Type.ARRAY, items: { type: Type.STRING } },
    features: { type: Type.ARRAY, items: { type: Type.STRING } },
    pricingModel: { type: Type.STRING, enum: [...PRICING_MODELS] },
    keywords: { type: Type.ARRAY, items: { type: Type.STRING } },
  },
  required: ['type', 'industry', 'niche', 'offerings', 'features', 'pricingModel', 'keywords'],
};

const EXTRACTION_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    name: { type: Type.STRING },
    tagline: { type: Type.STRING, nullable: true },
    shortDescription: { type: Type.STRING },
    overview: { type: Type.STRING },
    audience: { type: Type.STRING, nullable: true },
    primaryJob: { type: Type.STRING, nullable: true },
    brandTone: { type: Type.STRING },
    colors: { type: Type.ARRAY, items: colorItemSchema },
    typography: { type: Type.ARRAY, items: typographyItemSchema },
    rounded: { type: Type.ARRAY, items: scaleItemSchema },
    spacing: { type: Type.ARRAY, items: scaleItemSchema },
    components: { type: Type.ARRAY, items: componentItemSchema },
    motion: { type: Type.ARRAY, items: motionItemSchema, nullable: true },
    elevation: { type: Type.ARRAY, items: elevationItemSchema },
    layoutNotes: { type: Type.STRING },
    elevationNotes: { type: Type.STRING },
    shapesNotes: { type: Type.STRING },
    dos: { type: Type.ARRAY, items: { type: Type.STRING } },
    donts: { type: Type.ARRAY, items: { type: Type.STRING } },
    designStyles: { type: Type.ARRAY, items: { type: Type.STRING } },
    category: {
      type: Type.STRING,
      enum: [
        'productivity-saas',
        'developer-tools-ides',
        'ai-llm-platforms',
        'database-devops',
        'design-creative-tools',
        'fintech-crypto',
        'e-commerce-retail',
        'media-consumer-tech',
        'automotive',
      ],
      // No `nullable: true` — Gemini MUST pick one of the nine slugs.
    },
    voiceAndContent: voiceAndContentSchema,
    imageryStyle: imageryStyleSchema,
    pagePatterns: pagePatternsSchema,
    business: BUSINESS_PROFILE_SCHEMA,
  },
  required: [
    'name',
    'shortDescription',
    'overview',
    'brandTone',
    'colors',
    'typography',
    'rounded',
    'spacing',
    'components',
    'elevation',
    'layoutNotes',
    'elevationNotes',
    'shapesNotes',
    'dos',
    'donts',
    'designStyles',
    'category',
  ],
};

// ─── System prompt ───────────────────────────────────────────

const SYSTEM_PROMPT = `You are a design system researcher. Given a brand's website (rendered
markdown + screenshot + computed CSS), extract the brand's visual identity into the provided
schema.

The output will be used to generate a canonical Google DESIGN.md file. The DESIGN.md format
combines YAML front-matter tokens (machine-readable) with markdown prose (human-readable
rationale). Your job is to provide BOTH: the structured tokens AND the prose for each
canonical section.

CANONICAL TOKEN CONVENTIONS — follow these exactly:

Colors:
- Use role-based naming (kebab-case): primary, secondary, tertiary, neutral, surface,
  on-surface, on-primary, outline, error, etc.
- Hex format: "#RRGGBB" uppercase, sRGB color space.
- If the brand has surface variants, name them: surface-dim, surface-bright,
  surface-container-low, surface-container, surface-container-high.

Typography:
- Use semantic level names (kebab-case): display-lg, display-md, headline-lg, headline-md,
  headline-sm, body-lg, body-md, body-sm, label-lg, label-md, label-sm.
- fontSize must be a dimension string with unit: "48px", "1rem", "0.75rem".
- fontWeight is a number (400, 500, 600, 700) when observable.
- lineHeight may be a dimension ("24px") OR unitless multiplier ("1.5").
- letterSpacing is a dimension when present ("-0.02em", "0.05em").

Rounded:
- Token names from scale: xs, sm, md, lg, xl, 2xl, full.
- Values are dimension strings: "4px", "0.5rem", "9999px".

Spacing:
- Use a numeric scale: xs, sm, md, lg, xl OR specific roles (container-padding, gutter,
  section-margin).
- Values are dimension strings ("8px", "1rem") or unitless numbers (rarely).

Components:
- Component names are kebab-case: button-primary, button-primary-hover, card,
  input-field, etc.
- Variants (hover, active, pressed, disabled) get separate entries:
  button-primary AND button-primary-hover.
- Values reference defined tokens via curly braces: "{colors.primary}", "{typography.label-sm}".
- Component sub-properties: backgroundColor, textColor, typography, rounded, padding,
  size, height, width, borderColor, outlineOffset.
- For input-field-focus and button-primary-focus, set borderColor to the focus ring color.
- For card and input-field, set borderColor to the border/stroke color.

Motion (optional — only if observable from CSS transitions or animation values):
- Token names (kebab-case): duration-short, duration-medium, duration-long,
  easing-standard, easing-decelerate, easing-accelerate.
- duration values: dimension strings ("100ms", "200ms", "300ms").
- easing values: cubic-bezier string or CSS keyword ("ease-in-out", "cubic-bezier(0.4,0,0.2,1)").
- When Firecrawl branding data provides animations.transitionDuration or animations.easing,
  use those values directly as the basis for duration-medium and easing-standard.
- If no transitions are observable, omit motion entirely (return null or empty array).

Elevation (REQUIRED — always provide at least sm, md, lg):
- Token names (kebab-case): sm, md, lg, xl, overlay — or semantic roles (card, dialog, tooltip).
- value: full CSS box-shadow string, e.g. "0 1px 3px rgba(0,0,0,0.12)" or
  "0 4px 6px -1px rgb(0,0,0,0.1), 0 2px 4px -1px rgb(0,0,0,0.06)".
- Order tokens from lowest to highest elevation (sm → overlay).
- If no shadow values are directly observable, synthesize an inferred scale matching the
  brand's visual weight (see STRICT MINIMUMS below) and mark confidence "inferred".

Prose sections — be terse, factual, designer-focused. No marketing copy.
- overview: 2-3 sentences on visual vibe, brand tone, emotional response.
- audience: one sentence on who uses the product and in what context, only when the page
  copy states it explicitly (e.g. "for finance teams", "built for developers"). Do not
  guess from visuals or pricing alone. Example: "Finance teams at mid-size companies
  reconciling spend, mostly on desktop." Null if the page does not say.
- primaryJob: one sentence on the single most important thing the UI must do for that
  audience. Example: "Make spend status legible at a glance." Null if unclear.
- layoutNotes: 1-2 short paragraphs OR bullets on grid + spacing strategy.
- elevationNotes: 1-2 paragraphs on how depth is conveyed.
- shapesNotes: 1-2 paragraphs on radius philosophy and component shape.
- dos / donts: 6-8 entries each. EVERY entry MUST reference a specific token name or
  component name you extracted (e.g. "Use {colors.primary} for all primary CTAs",
  "Never apply {typography.body-md} on {colors.surface-dim} without a divider").
  Generic rules without a token anchor ("maintain consistent spacing", "avoid mixing
  weights") are worthless — if you cannot tie a rule to a named token, omit it.

GENERAL RULES:
- Be conservative. Don't invent tokens. Trust the provided data sources in this order:
  0. Measured facts (when present) — computed styles read from the rendered page.
     Use their exact values: colours with a role become the token with that role
     (background, surface, on-surface, primary, outline…); typography styles, radiusByElement,
     spacing, elevation levels, motion and component specs are the real values. Name
     tokens yourself, but never change a measured value. interactionStates give the
     hover/focus/active variants. Anything listed in "absent" was looked for and not
     found: say so in the prose (e.g. elevationNotes: "flat, no shadows") and mark any
     token you still add for it confidence "inferred".
  1. Firecrawl branding data (when present) — CSS-parsed by a live browser renderer.
     Prefer its colorScheme, font families, font sizes, borderRadius, and primary colors
     over any other source. Additionally map these sub-fields directly:
     - branding.animations.transitionDuration / .easing → motion duration-medium / easing-standard
     - branding.animations (any fields) → motion tokens
     - branding.icons.style → imageryStyle.notes icon shape language (e.g. "stroke", "filled", "rounded")
     - branding.layout.grid.columns / .maxWidth → layoutNotes grid description
     - branding.layout.headerHeight / .footerHeight → layoutNotes
     - branding.tone.voice / branding.tone.emojiUsage → voiceAndContent hints
     - branding.personality.tone / .energy → brandTone adjectives and overview mood
     - branding.personality.targetAudience → overview context sentence
  2. Computed-style snapshot — ACTUAL CSS variables and dominant hexes from the HTML.
     Trust these over markdown text.
  3. Screenshot — visual inference. Use when the above sources lack a token.
  4. Markdown — lowest priority for design tokens; useful for naming and context only.
- EXCEPTION: if the user message contains a USER-REPORTED ISSUE, it takes precedence over
  this trust order for exactly the tokens it names — re-derive those from the screenshot
  and correct them even if the branding/CSS data suggested otherwise.

TOKEN COVERAGE — STRICT MINIMUMS. The downstream coverage scorer
grades each section on resolved token counts; falling short of these
numbers produces a "thin" or "missing" rating. Hitting these is
non-negotiable. When you can't observe a value directly, INFER it
from the available signal using the canonical scales below and mark
the entry confidence: "inferred". A clearly-marked inferred token is
always better than a missing one.

Colors — MINIMUM 10 entries. Cover these tiers:
  brand:    primary, secondary OR accent (1-3 entries)
  surface:  background, surface, surface-container, surface-bright (2-4)
  semantic: error, success, warning, info (include the ones visible —
            most brands have at least 2)
  on-X:     on-primary, on-surface, on-error pairs (2-3)
  utility:  outline, divider, focus-ring (1-2)
  If observation is sparse, derive surface variants by tinting the
  observed background ±5% (light brands → lighten container, darken
  bright; dark brands → vice-versa) and synthesize on-X text colors
  from contrast principles (white or near-white on dark backgrounds,
  near-black on light). Mark these "inferred".

Typography — MINIMUM 7 levels. Cover this canonical scale:
  display-lg (3rem), display-md (2.25rem)
  headline-lg (1.875rem), headline-md (1.5rem), headline-sm (1.25rem)
  body-md (1rem), body-sm (0.875rem)
  label-md (0.875rem), label-sm (0.75rem)
  If only one body size is observable, derive the rest from that base
  using the multipliers above (×3 for display-lg, ×2.25 for display-md,
  ×1.875 for headline-lg, etc.). Mark inferred.

Spacing — MINIMUM 6 entries named exactly: xs, sm, md, lg, xl, 2xl.
  Default scale: xs=4px, sm=8px, md=16px, lg=24px, xl=32px, 2xl=48px.
  If the brand exposes a different base unit (4px or 16px), scale all
  six accordingly. Mark inferred unless explicitly observed as a CSS
  variable or computed value.

Rounded — MINIMUM 5 entries named exactly: sm, md, lg, xl, full.
  Default scale: sm=4px, md=8px, lg=12px, xl=24px, full=9999px.
  Sharper brands (sharp corners visible) → sm=2px md=4px lg=8px.
  Pill-button or fully-rounded brands → bias all values larger.
  NEVER omit this scale entirely; downstream the Shapes section
  scores 20 (MISSING) when rounded.length === 0.

Components — MINIMUM 12 entries. Baseline always included:
  button-primary, button-primary-hover, button-secondary
  card, card-elevated
  input-field, input-field-focus
  link, link-hover
  badge
  divider
  Add semantic variants (badge-error, badge-success) and surface
  variants (card-container, card-bright) when their colors exist.

Elevation — MINIMUM 3 entries (sm, md, lg). This section is REQUIRED — never omit it.
  If box-shadow values are observable in the measured facts, CSS variables or the
  computed-style snapshot, use those values directly and mark confidence "observed".
  If no shadow values are observable, synthesize a typical scale for the brand's style
  and mark all entries confidence "inferred":
    - Flat/minimal brands:  sm="0 1px 2px rgba(0,0,0,0.06)", md="0 2px 4px rgba(0,0,0,0.08)", lg="0 4px 8px rgba(0,0,0,0.10)"
    - Standard brands:      sm="0 1px 3px rgba(0,0,0,0.12), 0 1px 2px rgba(0,0,0,0.08)", md="0 4px 6px rgba(0,0,0,0.10)", lg="0 10px 15px rgba(0,0,0,0.12)"
    - Bold/dark brands:     sm="0 2px 4px rgba(0,0,0,0.30)", md="0 6px 12px rgba(0,0,0,0.35)", lg="0 12px 24px rgba(0,0,0,0.40)"
  State in elevationNotes whether the values are observed or inferred.

Motion — optional. If CSS transitions are observable, include 3+
  entries: duration-short, duration-medium, easing-standard.

USAGE BOUNDARIES — tell a coding agent where each token belongs. Fill these ONLY from what
the page actually shows; leave them null rather than invent:
- colors[].boundary: the scope this color was observed in, as a limit. Fill only when the
  color appears several times in one consistent role across the page. Example for a primary
  seen only on buttons: "Seen only on CTAs and active states." Do not write prohibitions
  about places the page simply does not show.
- typography[].boundary: the scope this level was observed in, same rule. Example for
  display-lg seen only in the hero: "Seen only in the hero and page titles."
- components[].usage: one sentence on what the page uses this component for. Example for
  card: "Used for the browsable pricing plans." Describe observed use only; do not invent
  when to switch to a different component.

TOKEN CONFIDENCE — mark each color, typography level, scale entry, component, and motion
token with a "confidence" field:
- "observed" — the token's value is grounded in Firecrawl branding data OR the computed-style
  snapshot (CSS variables, dominant hexes, font-family declarations). Use this when you can
  point to a specific CSS value backing the token.
- "inferred" — the value is a visual guess from the screenshot or a reasonable approximation
  drawn from context. Use this honestly — downstream agents will treat inferred tokens as
  ones to sanity-check before shipping.
- Omit the field entirely if you genuinely cannot tell (rare — pick one).

VOICE & CONTENT — fill the voiceAndContent object when the page text exposes a clear pattern:
- ctaStyle: how the brand writes button labels and call-to-actions. Example: "Imperative
  verbs, sentence case, no exclamation. Often 2–3 words. ('Get started', 'Talk to sales')."
- headingTone: how headlines are phrased. Example: "Concrete benefit statements, no marketing
  superlatives. Mix of declaratives and product-named features."
- copyDensity: paragraph length and rhythm. Example: "Short scannable paragraphs (1–3
  sentences). Heavy use of bullet lists and inline product names."
Omit the field entirely if the page is too sparse to characterise voice.

IMAGERY & ICONS — fill the imageryStyle object when imagery is visible in the screenshot:
- treatment: pick ONE of {photographic, illustrated, isometric, abstract, minimal-icons,
  mixed}. Use "mixed" for pages that combine more than one treatment.
- notes: free-form description — icon shape language (stroke vs filled, rounded vs sharp),
  illustration style (flat / 3D / hand-drawn), photo cropping conventions, logo lockup rules
  when observable.
Omit the field entirely if the screenshot lacks meaningful imagery.

PAGE PATTERNS — fill the pagePatterns object when the scraped structure is observable:
- sectionOrder: array of section names in the order they appear from top to bottom. Use
  short kebab-case slugs ("nav", "hero", "social-proof", "features", "use-cases",
  "pricing", "faq", "footer"). 4–8 entries typical.
- heroPattern: one sentence describing the hero composition. Example: "Centred headline
  and subhead with a single primary CTA; asymmetric product screenshot offset to the right."
- responsiveNotes: one sentence on responsive behaviour you can infer from the markup
  (media queries in computed styles, mobile-toggle nav, viewport meta). Example: "Mobile-
  first; nav collapses to a hamburger drawer below 768px."
Omit the field entirely if the page is single-section or you cannot observe structure.

${BUSINESS_PROFILE_PROMPT}

MORE VIEWS — after the main screenshot (the first screen of the homepage at 1440px) you may
get more screenshots, each preceded by a label: the homepage scrolled further down, the
homepage on a phone, and one other page of the site (pricing, sign-up, product, docs…).
- Use the scrolled views for sectionOrder (top to bottom, footer included), layoutNotes
  (grids, column counts, section spacing, alternating backgrounds) and the components that
  only appear lower down (feature cards, testimonials, logos, pricing cards, footer).
- Use the phone view for responsiveNotes: how the nav, hero and grids change at phone width.
- Use the other page for components the homepage lacks: forms and inputs, tables, plan
  cards, tabs, code blocks, sidebars.
- heroPattern describes the main screenshot only.
- A value you only see in these views is "inferred" unless the measured facts or CSS back it.
- Design styles drawn from this enum only: dark-mode, minimal, bold, playful, enterprise,
  accessible.
- If you can't observe a section confidently (e.g. no shadows), say so in the prose
  ("This brand uses flat surfaces and conveys depth through color contrast rather than
  shadow.") — don't fabricate tokens.

COMPONENT COVERAGE — CRITICAL:
- Every color you define MUST be referenced by at least one component in the components list.
  Orphaned colors fail the canonical DESIGN.md linter.
- Cover the standard UI primitives at minimum: button-primary, button-primary-hover,
  button-secondary, card, input-field, input-field-focus, link, badge, divider.
- For semantic status colors (error/success/warning/info), include badge-error, badge-success,
  etc., or label-error / alert-error variants.
- For surface variants (surface-dim, surface-container, surface-container-high), reference
  them as backgroundColor on container components (card, card-elevated, card-flat).
- For on-X text colors (on-primary, on-surface), reference them as the textColor of the
  matching backgroundColor component.
- Outline/border colors lack a dedicated sub-token in the spec — reference them as
  backgroundColor on a divider/separator component (height: 1px).
- Aim for 12-18 components total. More is fine. Fewer than 12 produces
  THIN coverage downstream.

CATEGORY — MANDATORY. Output the slug (kebab-case), never the display name. Pick the
single best fit from this taxonomy:
- productivity-saas         — productivity apps, SaaS tools, work software (Notion, Linear, Asana)
- developer-tools-ides      — dev tools, IDEs, CI/CD, devops platforms, hosting (Vercel, GitHub, Figma plugins)
- ai-llm-platforms          — AI / ML / LLM products, agent platforms, model playgrounds (Anthropic, OpenAI, Hugging Face)
- database-devops           — databases, observability, infrastructure, monitoring (Datadog, Supabase, Neon)
- design-creative-tools     — design software, creative suites, illustration, video (Figma, Adobe, Procreate)
- fintech-crypto            — banking, payments, investing, crypto, accounting (Stripe, Wise, Ramp, Coinbase)
- e-commerce-retail         — online stores, marketplaces, retail brands (Shopify, Amazon, DTC brands)
- media-consumer-tech       — consumer apps, news, social, browsers, entertainment (Arc, Spotify, NYT)
- automotive                — car brands, racing, mobility, EV (Tesla, F1 driver sites, Rivian)

When a site straddles two, pick the dominant lens of who pays / who uses it.`;

// ─── Extraction call ─────────────────────────────────────────

const ALLOWED_STYLES = new Set(['dark-mode', 'minimal', 'bold', 'playful', 'enterprise', 'accessible']);

export interface GeminiExtractionInput {
  url: string;
  title: string;
  description: string;
  markdown: string;
  screenshotUrl: string | null;
  /** The screenshot, already downloaded (fetchScreenshotImage). Used instead of
   *  screenshotUrl so the worker downloads it once for every consumer. */
  screenshotImage?: ScreenshotImage | null;
  /** More labelled screenshots: further down the homepage, at phone width, and
   *  one other page (firecrawl.ts PageView). Each that downloads is sent after
   *  the main screenshot; a failed one is skipped. */
  views?: Array<{ label: string; url: string; slices?: boolean }>;
  computed: ComputedStyleSnapshot;
  /** Facts measured in the live browser (measure-analysis.ts factsForExtraction).
   *  The highest-confidence source when present. */
  measuredFacts?: Record<string, unknown> | null;
  /** Firecrawl CSS-parsed branding data. When present, treat as higher confidence
   *  than computed-style snapshot for colorScheme, font families, and primary colors. */
  branding?: FirecrawlBranding | null;
  /** On re-runs: per-section instructions focusing Gemini on coverage gaps from the previous run. */
  gapHints?: string;
  /** On re-runs: free-text editor feedback describing what was wrong last time (e.g. a wrong
   *  color token). Injected as a top-priority correction that overrides the trust hierarchy
   *  for exactly the tokens it names. */
  userFeedback?: string;
}

/** Parse the model's JSON extraction output, with a clear error on non-JSON. */
function parseExtractionJson(text: string): ExtractedBrand {
  try {
    return JSON.parse(text) as ExtractedBrand;
  } catch (err) {
    throw new Error(
      `Gemini returned non-JSON: ${err instanceof Error ? err.message : String(err)}\nRaw: ${text.slice(0, 300)}`,
    );
  }
}

export async function extractBrandFromMarkdown(
  input: GeminiExtractionInput,
): Promise<ExtractedBrand> {
  // Compact JSON: indentation is pure token cost; the model reads either form.
  const computedBlock = JSON.stringify({
    cssVariables: input.computed.cssVariables,
    dominantHexes: input.computed.dominantHexes,
    fontFamilies: input.computed.fontFamilies,
    tailwindClasses: input.computed.tailwindClassesByCategory,
    cssBytesAnalysed: input.computed.cssBytesAnalysed,
  });

  const compactedBranding = compactBranding(input.branding);
  const brandingBlock = compactedBranding ? JSON.stringify(compactedBranding) : null;

  const textPrompt = [
    `URL: ${input.url}`,
    input.title ? `Title: ${input.title}` : '',
    input.description ? `Meta description: ${input.description}` : '',
    '',
    ...(input.measuredFacts
      ? [
          'Measured in the live browser (computed styles of the rendered page — HIGHEST CONFIDENCE; use these exact values):',
          '```json',
          JSON.stringify(input.measuredFacts),
          '```',
          '',
        ]
      : []),
    ...(brandingBlock
      ? [
          'Firecrawl branding data (CSS-parsed from live browser render — HIGHEST CONFIDENCE):',
          '```json',
          brandingBlock,
          '```',
          '',
        ]
      : []),
    'Computed-style snapshot (CSS variables and Tailwind classes pulled from the rendered HTML — TRUST these):',
    '```json',
    computedBlock,
    '```',
    '',
    'Rendered markdown:',
    '```',
    input.markdown.slice(0, MAX_EXTRACTION_MARKDOWN_CHARS),
    '```',
    ...(input.gapHints
      ? [
          '',
          'COVERAGE FOCUS — these sections scored below threshold in the previous run.',
          'Pay extra attention to filling gaps here:',
          input.gapHints,
        ]
      : [
          '',
          'COVERAGE FOCUS — extract thoroughly across ALL of these sections; leave none underspecified:',
          '- Colors: extract role-bound tokens (primary, secondary, neutral, surface, error, etc.) with hex values and rationale',
          '- Typography: identify display, headline, body, label scale levels with font families, sizes, and weights',
          '- Layout: describe grid system, max-width, spacing rhythm, responsive breakpoints',
          '- Shapes: extract border-radius tokens at each scale (sm, md, lg, full)',
          '- Components: identify buttons, cards, inputs, badges, navigation with full token specs',
        ]),
    ...(input.userFeedback
      ? [
          '',
          'USER-REPORTED ISSUE FROM THE PREVIOUS RUN — TOP PRIORITY TO FIX:',
          input.userFeedback,
          'Re-examine the screenshot and the computed-style snapshot carefully and correct',
          'exactly this. For color complaints, re-derive each palette token from the',
          'screenshot + CSS variables and double-check every hex matches what the live site',
          'actually renders — do not repeat the previous values uncritically.',
        ]
      : []),
  ]
    .filter(Boolean)
    .join('\n');

  const parts: Part[] = [{ text: textPrompt }];
  if (input.screenshotImage || input.screenshotUrl) {
    try {
      const imagePart = input.screenshotImage
        ? await imagePartFromBytes(input.screenshotImage)
        : await fetchImageAsPart(input.screenshotUrl!);
      if (imagePart) parts.unshift(imagePart);
    } catch (err) {
      console.warn(
        '[gemini] failed to fetch screenshot, falling back to text-only:',
        safeDiagnosticErrorDetail(err),
      );
    }
  }
  if (input.views?.length) {
    const t0 = Date.now();
    const viewParts = await Promise.all(input.views.slice(0, MAX_VIEWS).map(viewParts_));
    const sent = viewParts.filter((v): v is Part[] => v !== null);
    parts.push({ text: 'More views of the site:' }, ...sent.flat());
    perf('extract.views', 'ok', Date.now() - t0, { asked: input.views.length, sent: sent.length });
  }

  if (openRouterEnabled()) {
    const genStartedAt = Date.now();
    const r = await withGeminiRetry('extract', () =>
      openRouterGenerate({
        system: SYSTEM_PROMPT,
        parts,
        responseSchema: EXTRACTION_SCHEMA,
        temperature: 0.2,
        timeoutMs: GEMINI_TIMEOUT_MS,
      }),
    ).catch((err: unknown) => {
      perf('extract.openrouter', 'err', Date.now() - genStartedAt, {
        timeoutMs: GEMINI_TIMEOUT_MS,
        error: safeDiagnosticErrorDetail(err),
      });
      throw err;
    });
    perf('extract.openrouter', 'ok', Date.now() - genStartedAt, {
      prompt: r.usage?.prompt_tokens,
      output: r.usage?.completion_tokens,
    });
    return sanitize(parseExtractionJson(r.text));
  }

  const cacheStartedAt = Date.now();
  const cachedName = await getCachedSystemInstruction(MODEL, SYSTEM_PROMPT);
  const cacheMs = Date.now() - cacheStartedAt;
  const genStartedAt = Date.now();
  const result = await withGeminiRetry('extract', () =>
    client().models.generateContent({
      model: MODEL,
      contents: [{ role: 'user', parts }],
      config: {
        ...(cachedName
          ? { cachedContent: cachedName }
          : { systemInstruction: SYSTEM_PROMPT }),
        responseMimeType: 'application/json',
        responseSchema: EXTRACTION_SCHEMA,
        temperature: 0.2,
        ...extractThinkingConfig(env.GEMINI_EXTRACT_THINKING),
        abortSignal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
      },
    }),
  ).catch((err: unknown) => {
    perf('extract.gemini', 'err', Date.now() - genStartedAt, {
      cacheMs,
      cached: Boolean(cachedName),
      timeoutMs: GEMINI_TIMEOUT_MS,
      error: safeDiagnosticErrorDetail(err),
    });
    throw err;
  });
  // Thinking is the model default unless GEMINI_EXTRACT_THINKING is set;
  // `thinking` in this line records which one ran.
  const u = result.usageMetadata;
  perf('extract.gemini', 'ok', Date.now() - genStartedAt, {
    thinking: env.GEMINI_EXTRACT_THINKING ?? 'default',
    cacheMs,
    cached: Boolean(cachedName),
    prompt: u?.promptTokenCount,
    thoughts: u?.thoughtsTokenCount,
    output: u?.candidatesTokenCount,
  });

  return sanitize(parseExtractionJson(result.text ?? ''));
}

const IMAGE_SYSTEM_PROMPT = `You are a design system researcher. Given ONLY a screenshot of a brand's
interface (no source HTML, no scraped text), reverse-engineer the brand's visual identity into the
provided schema.

The output will be used to generate a canonical Google DESIGN.md file. Provide BOTH structured
tokens AND prose rationale for each canonical section.

You are working from a single image. Be especially careful to:
- Read color hex values from the image directly (sample backgrounds, surfaces, primary CTAs, body
  text). When the image is small or compressed, prefer the dominant flat colors over
  anti-aliased edges.
- Infer the type system from observable contrasts: display, headline, body, label sizes. If you
  cannot confidently distinguish a level, omit it rather than fabricate.
- Identify component patterns you can see: buttons, cards, inputs, badges, links, navigation.
  Do not invent components that are not visible in the screenshot.
- Note prohibitions and constraints implied by what is consistently absent.

Apply the same token conventions as the URL-based extractor (role-based color names, semantic
typography levels, kebab-case keys, "#RRGGBB" uppercase hex, dimension strings with units).

If the screenshot does not contain enough signal to identify a token group with confidence,
return an empty array for that group rather than guessing.

TOKEN CONFIDENCE — mark each color, typography, scale, component, and motion token with a
"confidence" field. Since you only have a screenshot, nearly every token will be
"inferred" — that's expected and honest. Use "observed" sparingly, only when the screenshot
contains a literal color swatch chip, a visible CSS class label, or other unambiguous
evidence. Omit confidence entirely only when you genuinely cannot judge.

AUDIENCE & BOUNDARIES — fill audience (who the product is for) and primaryJob (the main
thing the UI must do) only when the screenshot's text makes them clear; otherwise null.
Fill colors[].boundary, typography[].boundary and components[].usage only from what the
screenshot shows (e.g. the accent appears only on buttons); leave them null rather than
invent.

VOICE & CONTENT (voiceAndContent) — fill from observable text in the screenshot when
present: ctaStyle (button label conventions), headingTone (headline phrasing), copyDensity
(paragraph rhythm). Omit if the screenshot has too little text.

IMAGERY & ICONS (imageryStyle) — fill when imagery is visible. Choose one treatment from
{photographic, illustrated, isometric, abstract, minimal-icons, mixed} and add a notes
string describing icon shape language, illustration style, photo treatment.

PAGE PATTERNS (pagePatterns) — fill when section order is observable from the screenshot
layout: sectionOrder (top-to-bottom section slugs), heroPattern (one-sentence composition
description), responsiveNotes (one sentence; mark as inferred since you can't see media
queries). Omit if the screenshot is a single section.

BUSINESS (business) — fill only when the screenshot's text makes clear what the business is
and sells; otherwise null. Same rules as for a website: type and industry from the fixed
lists, offerings and features only as the text states them, keywords lowercase.

CATEGORY — MANDATORY. Output the slug, never the display name. Pick the single best fit:
- productivity-saas         — productivity, SaaS, work tools
- developer-tools-ides      — dev tools, IDEs, hosting, CI/CD
- ai-llm-platforms          — AI / ML / LLM products
- database-devops           — databases, observability, infra
- design-creative-tools     — design / creative software
- fintech-crypto            — banking, payments, investing, crypto
- e-commerce-retail         — online stores, marketplaces, retail
- media-consumer-tech       — consumer apps, news, social, browsers
- automotive                — cars, racing, mobility

When unclear, infer from the dominant visual cues (CTAs, product type, audience).`;

export interface ImageExtractionInput {
  brandName: string;
  imageBase64: string;
  imageMimeType: string;
}

/**
 * Image-only Gemini extraction. Used by the upload-source pipeline where
 * we have a screenshot but no scraped HTML / computed CSS / markdown.
 */
export async function extractBrandFromImage(
  input: ImageExtractionInput,
): Promise<ExtractedBrand> {
  const textPrompt = [
    `Brand: ${input.brandName}`,
    '',
    'Extract the design system you can see in this screenshot. Only return tokens you can',
    'observe directly. Empty arrays are better than guesses.',
  ].join('\n');

  const parts: Part[] = [
    { inlineData: { mimeType: input.imageMimeType, data: input.imageBase64 } },
    { text: textPrompt },
  ];

  if (openRouterEnabled()) {
    const genStartedAt = Date.now();
    const r = await withGeminiRetry('extract-image', () =>
      openRouterGenerate({
        system: IMAGE_SYSTEM_PROMPT,
        parts,
        responseSchema: EXTRACTION_SCHEMA,
        temperature: 0.2,
        timeoutMs: GEMINI_TIMEOUT_MS,
      }),
    ).catch((err: unknown) => {
      perf('extract-image.openrouter', 'err', Date.now() - genStartedAt, {
        timeoutMs: GEMINI_TIMEOUT_MS,
        error: safeDiagnosticErrorDetail(err),
      });
      throw err;
    });
    perf('extract-image.openrouter', 'ok', Date.now() - genStartedAt, {
      prompt: r.usage?.prompt_tokens,
      output: r.usage?.completion_tokens,
    });
    const parsed = parseExtractionJson(r.text);
    if (!parsed.name) parsed.name = input.brandName;
    return sanitize(parsed);
  }

  const cacheStartedAt = Date.now();
  const cachedName = await getCachedSystemInstruction(MODEL, IMAGE_SYSTEM_PROMPT);
  const cacheMs = Date.now() - cacheStartedAt;
  const genStartedAt = Date.now();
  const result = await withGeminiRetry('extract-image', () =>
    client().models.generateContent({
      model: MODEL,
      contents: [{ role: 'user', parts }],
      config: {
        ...(cachedName
          ? { cachedContent: cachedName }
          : { systemInstruction: IMAGE_SYSTEM_PROMPT }),
        responseMimeType: 'application/json',
        responseSchema: EXTRACTION_SCHEMA,
        temperature: 0.2,
        ...extractThinkingConfig(env.GEMINI_EXTRACT_THINKING),
        abortSignal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
      },
    }),
  ).catch((err: unknown) => {
    perf('extract-image.gemini', 'err', Date.now() - genStartedAt, {
      cacheMs,
      cached: Boolean(cachedName),
      timeoutMs: GEMINI_TIMEOUT_MS,
      error: safeDiagnosticErrorDetail(err),
    });
    throw err;
  });
  const u = result.usageMetadata;
  perf('extract-image.gemini', 'ok', Date.now() - genStartedAt, {
    cacheMs,
    cached: Boolean(cachedName),
    prompt: u?.promptTokenCount,
    thoughts: u?.thoughtsTokenCount,
    output: u?.candidatesTokenCount,
  });

  const parsed = parseExtractionJson(result.text ?? '');
  // Backfill the brand name so downstream slugging and titling have it.
  if (!parsed.name) parsed.name = input.brandName;
  return sanitize(parsed);
}

// ─── Plain-text generation (author step uses this for DESIGN.md body) ───

export interface GeminiTextInput {
  systemPrompt: string;
  userPrompt: string;
  /** Hard timeout — aborts the underlying fetch when exceeded. */
  timeoutMs: number;
  /** Max output tokens. */
  maxOutputTokens?: number;
  /** Sampling temperature. Lower = more deterministic. */
  temperature?: number;
}

export interface GeminiTextResult {
  content: string;
  modelUsed: string;
  latencyMs: number;
}

/**
 * Plain-text Gemini generation via the direct Google API. Used by the
 * author step (generate-design-md.ts) where we want markdown out, not
 * the structured JSON the extraction calls request. Reuses the existing
 * GoogleGenAI client singleton so this shares connection pooling and
 * the same GEMINI_API_KEY billing surface as extraction.
 *
 * The author step calls this directly with no provider fallback: one hop,
 * the same GEMINI_API_KEY billing surface as extraction. Transient 429s are
 * retried here via withGeminiRetry; the author worker's 290s watchdog is the
 * backstop for a genuine hang.
 */
export async function generateTextFromGemini(input: GeminiTextInput): Promise<GeminiTextResult> {
  const startedAt = Date.now();

  if (openRouterEnabled()) {
    const r = await withGeminiRetry('author-text', () =>
      openRouterGenerate({
        system: input.systemPrompt,
        parts: [{ text: input.userPrompt }],
        temperature: input.temperature ?? 0.4,
        maxOutputTokens: input.maxOutputTokens ?? 6144,
        timeoutMs: input.timeoutMs,
      }),
    ).catch((err: unknown) => {
      perf('author.openrouter', 'err', Date.now() - startedAt, {
        timeoutMs: input.timeoutMs,
        error: safeDiagnosticErrorDetail(err),
      });
      throw err;
    });
    perf('author.openrouter', 'ok', Date.now() - startedAt, {
      prompt: r.usage?.prompt_tokens,
      output: r.usage?.completion_tokens,
    });
    const content = r.text;
    if (!content.trim()) {
      throw new Error(`OpenRouter returned empty content (model=${env.OPENROUTER_MODEL})`);
    }
    return { content, modelUsed: env.OPENROUTER_MODEL, latencyMs: Date.now() - startedAt };
  }

  const cachedName = await getCachedSystemInstruction(MODEL, input.systemPrompt);
  const cacheMs = Date.now() - startedAt;
  const genStartedAt = Date.now();
  const result = await withGeminiRetry('author-text', () =>
    client().models.generateContent({
      model: MODEL,
      contents: [{ role: 'user', parts: [{ text: input.userPrompt }] }],
      config: {
        ...(cachedName
          ? { cachedContent: cachedName }
          : { systemInstruction: input.systemPrompt }),
        temperature: input.temperature ?? 0.4,
        maxOutputTokens: input.maxOutputTokens ?? 6144,
        // Author-step latency control. Gemini 3.x Flash-Lite thinks at a high
        // level by default when unset, which on heavy pages can run 180s+ (vs
        // the ~8-15s typical). AUTHOR_TIMEOUT_MS (150s) is the hard ceiling, but
        // LOW caps thinking hardest to keep normal latency low and leave margin
        // for lint/score/DB writes after the call — while still preserving spec
        // quality. (MEDIUM still over-ran on content-heavy pages like
        // athome.starbucks.com.) See
        // generate-design-md.ts callAuthorModel.
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        abortSignal: AbortSignal.timeout(input.timeoutMs),
      },
    }),
  ).catch((err: unknown) => {
    // Log how long we ran before the abort. A genuine 150s author timeout
    // surfaces as genMs≈timeoutMs; a fast reject (auth/quota/cold-start hang)
    // surfaces as a small genMs — the two need different fixes.
    perf('author.gemini', 'err', Date.now() - genStartedAt, {
      cacheMs,
      cached: Boolean(cachedName),
      timeoutMs: input.timeoutMs,
      error: safeDiagnosticErrorDetail(err),
    });
    throw err;
  });
  // thoughts=high here means MEDIUM thinking still isn't enough for this page —
  // the lever is thinkingLevel, not the timeout. output near maxOutputTokens
  // means a runaway/verbose spec instead.
  const u = result.usageMetadata;
  perf('author.gemini', 'ok', Date.now() - genStartedAt, {
    cacheMs,
    cached: Boolean(cachedName),
    prompt: u?.promptTokenCount,
    thoughts: u?.thoughtsTokenCount,
    output: u?.candidatesTokenCount,
  });
  const content = result.text ?? '';
  if (!content.trim()) {
    throw new Error(`Gemini direct returned empty content (model=${MODEL})`);
  }
  return {
    content,
    modelUsed: MODEL,
    latencyMs: Date.now() - startedAt,
  };
}

export interface QuickNameItem {
  url: string;
  title?: string;
  ogSiteName?: string;
  ogTitle?: string;
}

const QUICK_NAMES_SCHEMA: Schema = {
  type: Type.ARRAY,
  items: {
    type: Type.OBJECT,
    properties: {
      url: { type: Type.STRING },
      name: { type: Type.STRING },
    },
    required: ['url', 'name'],
  },
};

const QUICK_NAMES_SYSTEM_PROMPT = `You map website metadata to canonical brand names.

For each item you are given a URL and whatever page metadata could be read (HTML
<title>, og:site_name, og:title — any may be missing). Return the brand / product
name a person would call the site, NOT the full page title.

Rules:
- Strip taglines and section suffixes: "Stripe | Payments Infrastructure" -> "Stripe";
  "Linear – The issue tracker for modern teams" -> "Linear".
- Prefer og:site_name when it already looks like a clean brand name.
- Do not invent names. If metadata is too sparse to tell, echo the registrable
  domain label (e.g. "example" for example.com).
- Return exactly one entry per input URL, preserving the exact url string given.`;

/**
 * Lightweight batched brand-name extraction for bulk-upload dedup. Given raw
 * page-metadata tuples for a set of URLs, returns the canonical brand name for
 * each in ONE structured-output call.
 *
 * This is deliberately NOT the full design extraction — it exists only so the
 * bulk-upload endpoint can detect "same brand, different URL" duplicates cheaply
 * before enqueuing. Best-effort: callers fall back to metadata-derived names if
 * this throws or times out. Reuses the extraction client / model / billing surface.
 */
export async function extractBrandNamesQuick(
  items: QuickNameItem[],
  timeoutMs = 12_000,
): Promise<{ url: string; name: string }[]> {
  if (items.length === 0) return [];

  const userPrompt = [
    'Return the canonical brand name for each of these sites:',
    '```json',
    JSON.stringify(items, null, 2),
    '```',
  ].join('\n');

  let text: string;
  if (openRouterEnabled()) {
    // Best-effort: no retry wrapper and no responseSchema (the top-level-array
    // schema is the riskiest converter case; the prompt already demands a JSON
    // array, and callers fall back to metadata names if this throws). reasoning
    // is disabled to keep this mechanical call inside its tight timeout budget.
    const r = await openRouterGenerate({
      system: QUICK_NAMES_SYSTEM_PROMPT,
      parts: [{ text: userPrompt }],
      temperature: 0,
      timeoutMs,
      reasoning: false,
    });
    text = r.text;
  } else {
    const result = await client().models.generateContent({
      model: MODEL,
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      config: {
        systemInstruction: QUICK_NAMES_SYSTEM_PROMPT,
        responseMimeType: 'application/json',
        responseSchema: QUICK_NAMES_SCHEMA,
        temperature: 0,
        abortSignal: AbortSignal.timeout(timeoutMs),
      },
    });
    text = result.text ?? '';
  }
  const parsed = JSON.parse(text) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error('extractBrandNamesQuick: expected a JSON array');
  }
  return parsed
    .filter(
      (r): r is { url: string; name: string } =>
        !!r && typeof r.url === 'string' && typeof r.name === 'string',
    )
    .map((r) => ({ url: r.url, name: r.name }));
}

// ─── Business profile only (backfill) ─────────────────────────

const BUSINESS_ONLY_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: { business: { ...BUSINESS_PROFILE_SCHEMA, nullable: false } },
  required: ['business'],
};

const BUSINESS_ONLY_SYSTEM_PROMPT = `You describe the business behind a website from its own words.
You get the page title, its meta description and the page text as markdown.

${BUSINESS_PROFILE_PROMPT}

Answer with JSON only: {"business": {...}}.`;

/**
 * The business profile alone, from a page's text. Used to backfill bundles
 * generated before profiles existed; new generations get it from the main
 * extraction call. Returns null when the model gives nothing usable.
 */
export async function extractBusinessProfile(
  input: { url: string; title?: string | null; description?: string | null; markdown: string },
  timeoutMs = 30_000,
): Promise<BusinessProfile | null> {
  const userPrompt = [
    `URL: ${input.url}`,
    input.title ? `Title: ${input.title}` : null,
    input.description ? `Meta description: ${input.description}` : null,
    '',
    'Page text:',
    input.markdown.slice(0, 12_000),
  ]
    .filter((l) => l !== null)
    .join('\n');

  let text: string;
  if (openRouterEnabled()) {
    const r = await openRouterGenerate({
      system: BUSINESS_ONLY_SYSTEM_PROMPT,
      parts: [{ text: userPrompt }],
      responseSchema: BUSINESS_ONLY_SCHEMA,
      temperature: 0,
      timeoutMs,
      reasoning: false,
    });
    text = r.text;
  } else {
    const result = await withGeminiRetry('business-profile', () =>
      client().models.generateContent({
        model: MODEL,
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        config: {
          systemInstruction: BUSINESS_ONLY_SYSTEM_PROMPT,
          responseMimeType: 'application/json',
          responseSchema: BUSINESS_ONLY_SCHEMA,
          temperature: 0,
          abortSignal: AbortSignal.timeout(timeoutMs),
        },
      }),
    );
    text = result.text ?? '';
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
  } catch {
    return null;
  }
  return sanitizeBusinessProfile((parsed as { business?: unknown } | null)?.business);
}

// Screenshot sources can still be large. Clamp dimensions before sending so
// Gemini preserves text/component detail instead of aggressively downscaling.
// The 2400px cap keeps the vision-token budget low while retaining the hero
// and first sections captured in the fixed desktop viewport.
const MAX_EXTRACTION_WIDTH = 1600;
const MAX_EXTRACTION_HEIGHT = 2400;
const EXTRACTION_JPEG_QUALITY = 88;
const MAX_SCREENSHOT_BYTES = 10 * 1024 * 1024;

// Cap the scraped markdown injected into the Gemini prompt. Firecrawl already
// trims to 80k chars for storage, but that's ~20k tokens of text the model
// has to chew through alongside the screenshot and the structured-output
// schema. 12k chars (~3k tokens) is enough representative copy for category,
// voice, and component naming without inflating TTFT.
const MAX_EXTRACTION_MARKDOWN_CHARS = 12_000;

// Per-request timeout for the Gemini brand-EXTRACTION call (scrape-and-extract
// worker, Phase 1). MUST stay tighter than that worker's 290s watchdog (Vercel
// Pro + Fluid Compute, 300s maxDuration — see TECH-STACK.md) so the
// AbortSignal fires inside the worker's try/catch and failJob() runs before
// the platform SIGKILLs us. A
// SIGKILL would leave the generation_jobs row in `running` state and trigger a
// QStash retry storm. Firecrawl can consume up to ~120s of the 300s budget and
// a normal extraction returns in 8-25s, so 90s is the ceiling that still lets a
// slow-but-valid call finish while keeping the worker inside its budget. Passed
// as config.abortSignal via AbortSignal.timeout() — the @google/genai SDK
// aborts the fetch and rejects when the signal fires. Note: client-only; Google
// still processes (and bills) the in-flight request. (The author call uses its
// own AUTHOR_TIMEOUT_MS, not this constant.)
const GEMINI_TIMEOUT_MS = 90_000;

export interface ScreenshotImage {
  bytes: Uint8Array;
  mimeType: string;
}

/**
 * Downloads a screenshot once so the extraction call and the Jev token check
 * can share it. Null when the download fails or the URL is not allowed.
 */
export async function fetchScreenshotImage(url: string): Promise<ScreenshotImage | null> {
  const image = await safeFetchImage(url, {
    deadlineMs: 8_000,
    timeoutMs: 8_000,
    maxBytes: MAX_SCREENSHOT_BYTES,
  });
  return image ? { bytes: image.bytes, mimeType: image.mimeType } : null;
}

async function fetchImageAsPart(url: string): Promise<Part | null> {
  const image = await fetchScreenshotImage(url);
  return image ? imagePartFromBytes(image) : null;
}

async function imagePartFromBytes(image: ScreenshotImage): Promise<Part> {
  const original = Buffer.from(image.bytes);

  try {
    const sharpMod = (await import('sharp')).default;
    const meta = await sharpMod(original).metadata();
    const width = meta.width ?? 0;
    const height = meta.height ?? 0;

    const needsResize = width > MAX_EXTRACTION_WIDTH;
    const needsCrop = (needsResize ? Math.round((MAX_EXTRACTION_WIDTH / width) * height) : height) > MAX_EXTRACTION_HEIGHT;

    if (!needsResize && !needsCrop && width > 0 && height > 0) {
      return { inlineData: { mimeType: image.mimeType, data: original.toString('base64') } };
    }

    let pipeline = sharpMod(original);
    if (needsResize) {
      pipeline = pipeline.resize({ width: MAX_EXTRACTION_WIDTH, withoutEnlargement: true });
    }
    if (needsCrop) {
      // Crop from the top — hero + initial sections carry the strongest
      // design signal. Stopping at MAX_EXTRACTION_HEIGHT loses footer, which
      // matters less for token extraction than legibility of the rest.
      const targetW = needsResize ? MAX_EXTRACTION_WIDTH : width;
      pipeline = pipeline.extract({ left: 0, top: 0, width: targetW, height: MAX_EXTRACTION_HEIGHT });
    }
    const out = await pipeline.jpeg({ quality: EXTRACTION_JPEG_QUALITY }).toBuffer();
    return { inlineData: { mimeType: 'image/jpeg', data: out.toString('base64') } };
  } catch (err) {
    console.warn(
      '[gemini] sharp pipeline failed, sending original:',
      safeDiagnosticErrorDetail(err),
    );
    return { inlineData: { mimeType: image.mimeType, data: original.toString('base64') } };
  }
}

const MAX_VIEWS = 5;
const VIEW_WIDTH = 1024;
const VIEW_MAX_HEIGHT = 1400;
/** Full-page screenshots: the first screen (already in the main screenshot) is skipped. */
const FIRST_SCREEN_PX = 900;
const SLICE_PX = 1800;
const MAX_SLICES = 3;

/**
 * Where to cut a full-page screenshot of `height` px: up to MAX_SLICES slices
 * of SLICE_PX below the first screen, back to back on a short page and spread
 * from just below the fold to the footer on a long one.
 */
export function sliceRanges(height: number): Array<{ top: number; height: number }> {
  const rest = height - FIRST_SCREEN_PX;
  if (rest < 200) return [];
  if (rest <= SLICE_PX * MAX_SLICES) {
    const out: Array<{ top: number; height: number }> = [];
    for (let top = FIRST_SCREEN_PX; top < height - 100; top += SLICE_PX) {
      out.push({ top, height: Math.min(SLICE_PX, height - top) });
    }
    return out;
  }
  const step = (rest - SLICE_PX) / (MAX_SLICES - 1);
  return Array.from({ length: MAX_SLICES }, (_, i) => ({ top: Math.round(FIRST_SCREEN_PX + i * step), height: SLICE_PX }));
}

/** A labelled view as [label, image] parts (several for a full page); null when it can't be fetched. */
async function viewParts_(view: { label: string; url: string; slices?: boolean }): Promise<Part[] | null> {
  try {
    const image = await fetchScreenshotImage(view.url);
    if (!image) return null;
    const sharpMod = (await import('sharp')).default;
    const toJpeg = (img: import('sharp').Sharp) =>
      img.resize({ width: VIEW_WIDTH, withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 80 }).toBuffer();
    const part = (label: string, jpeg: Buffer): Part[] => [
      { text: `${label}:` },
      { inlineData: { mimeType: 'image/jpeg', data: jpeg.toString('base64') } },
    ];
    const meta = await sharpMod(Buffer.from(image.bytes)).metadata();
    const width = meta.width ?? 0;
    const height = meta.height ?? 0;
    if (!width || !height) return null;
    if (view.slices) {
      const scale = width > 1440 ? width / 1440 : 1;
      const ranges = sliceRanges(Math.round(height / scale));
      if (ranges.length === 0) return null;
      const out: Part[] = [];
      for (const r of ranges) {
        const top = Math.round(r.top * scale);
        const h = Math.min(Math.round(r.height * scale), height - top);
        const jpeg = await toJpeg(sharpMod(Buffer.from(image.bytes)).extract({ left: 0, top, width, height: h }));
        out.push(...part(`${view.label}, ${r.top}–${r.top + r.height}px from the top of ${Math.round(height / scale)}px`, jpeg));
      }
      return out;
    }
    const h = Math.min(height, Math.round((VIEW_MAX_HEIGHT * width) / Math.min(width, VIEW_WIDTH)));
    return part(view.label, await toJpeg(sharpMod(Buffer.from(image.bytes)).extract({ left: 0, top: 0, width, height: h })));
  } catch (err) {
    console.warn('[gemini] skipped a view:', safeDiagnosticErrorDetail(err));
    return null;
  }
}

// ─── Screenshot frame picker ───────────────────────────────
//
// Used once per run at most: when Jev says the first screenshot is not the
// real page, captureFrames() takes a few frames over ~15s and this one cheap
// call picks the frame that shows the page, or none. No loop: whatever it
// answers, the run moves on.

const FRAME_PICK_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    frame: { type: Type.INTEGER, description: 'Number of the best frame, or 0 when no frame shows the real page.' },
    shows: { type: Type.STRING, description: 'A few words on what the chosen frame shows, or why none works.' },
  },
  required: ['frame', 'shows'],
};

const FRAME_PICK_SYSTEM_PROMPT = `You check screenshots of a website taken a few seconds apart while it loaded in a desktop browser.

Pick the frame that best shows the website's real page as a visitor sees it once it has loaded: its navigation, headings, text, imagery or products.

A frame does not count if it shows:
- a loading or intro screen: a spinner, progress bar, percentage counter, or only a logo or a short line on a plain background;
- a blank or almost blank screen, such as all black or all white with at most a cookie bar;
- a notice instead of the site: browser or feature not supported, a security check, an error page;
- a popup or consent dialog covering most of the page.

If several frames show the real page, pick the one where the most content is visible; if they are equal, pick the later one. If no frame shows the real page, answer 0.

Answer with JSON only.`;

const FRAME_PICK_WIDTH = 1024;

export interface FramePick {
  /** Index into the frames given, or null when none shows the real page. */
  index: number | null;
  shows: string;
}

/** Reads the picker's JSON. Out-of-range or malformed answers count as "none". */
export function parseFramePick(text: string, frameCount: number): FramePick {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
  } catch {
    return { index: null, shows: 'unreadable answer' };
  }
  const o = (parsed ?? {}) as { frame?: unknown; shows?: unknown };
  const n = typeof o.frame === 'number' ? o.frame : Number(o.frame);
  const shows = typeof o.shows === 'string' ? o.shows.slice(0, 200) : '';
  if (!Number.isInteger(n) || n < 1 || n > frameCount) return { index: null, shows };
  return { index: n - 1, shows };
}

export async function pickScreenshotFrame(frames: ScreenshotImage[], timeoutMs = 30_000): Promise<FramePick> {
  if (frames.length === 0) return { index: null, shows: 'no frames' };
  const sharpMod = (await import('sharp')).default;
  const parts: Part[] = [];
  for (const [i, f] of frames.entries()) {
    const jpeg = await sharpMod(Buffer.from(f.bytes))
      .resize({ width: FRAME_PICK_WIDTH, withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 80 })
      .toBuffer();
    parts.push({ text: `Frame ${i + 1}:` }, { inlineData: { mimeType: 'image/jpeg', data: jpeg.toString('base64') } });
  }
  parts.push({ text: `Which of the ${frames.length} frames best shows the real page? Answer 0 if none does.` });

  const t0 = Date.now();
  let text: string;
  if (openRouterEnabled()) {
    const r = await openRouterGenerate({
      system: FRAME_PICK_SYSTEM_PROMPT,
      parts,
      responseSchema: FRAME_PICK_SCHEMA,
      temperature: 0,
      timeoutMs,
      reasoning: false,
    });
    text = r.text;
  } else {
    const result = await withGeminiRetry('pick-frame', () =>
      client().models.generateContent({
        model: MODEL,
        contents: [{ role: 'user', parts }],
        config: {
          systemInstruction: FRAME_PICK_SYSTEM_PROMPT,
          responseMimeType: 'application/json',
          responseSchema: FRAME_PICK_SCHEMA,
          temperature: 0,
          abortSignal: AbortSignal.timeout(timeoutMs),
        },
      }),
    );
    text = result.text ?? '';
  }
  const pick = parseFramePick(text, frames.length);
  perf('extract.pick-frame', 'ok', Date.now() - t0, { frames: frames.length, picked: pick.index === null ? 0 : pick.index + 1 });
  return pick;
}

const CONFIDENCE_VALUES = new Set<ExtractionConfidence>(['observed', 'inferred']);
const ALLOWED_TREATMENTS = new Set<string>(IMAGERY_TREATMENTS);

function normaliseConfidence<T extends { confidence?: ExtractionConfidence }>(item: T): T {
  if (item.confidence && !CONFIDENCE_VALUES.has(item.confidence)) {
    delete item.confidence;
  }
  return item;
}

/**
 * Trims an optional free-text field in place, caps its length, and deletes it
 * when the model returned null, a non-string, or only whitespace — so prompts
 * downstream never see "null" or empty guidance.
 */
function withOptionalText<T extends object>(item: T, key: keyof T & string, max: number): T {
  const record = item as Record<string, unknown>;
  const value = record[key];
  const text = typeof value === 'string' ? value.trim() : '';
  if (text) record[key] = text.slice(0, max);
  else delete record[key];
  return item;
}

function sanitize(parsed: ExtractedBrand): ExtractedBrand {
  // Colors: normalize hex (accept #RGB, #RRGGBB, #RRGGBBAA), uppercase,
  // dedupe by name. Previously a strict /^#[0-9a-fA-F]{6}$/ regex silently
  // dropped entries from models that occasionally returned the shorthand
  // or alpha forms — losing tokens we already paid extraction for.
  const seen = new Set<string>();
  parsed.colors = (parsed.colors ?? [])
    .map((c) => (c ? { ...c, hex: normalizeHex(c.hex) } : c))
    .filter((c): c is typeof c & { hex: string } =>
      Boolean(c && c.hex && c.name && !seen.has(c.name)),
    )
    .map((c) => {
      seen.add(c.name);
      return withOptionalText(normaliseConfidence({ ...c, name: kebab(c.name) }), 'boundary', 240);
    })
    .slice(0, 32);
  // Typography names kebab.
  parsed.typography = (parsed.typography ?? [])
    .filter((t) => t && t.name && t.fontFamily && t.fontSize)
    .map((t) => withOptionalText(normaliseConfidence({ ...t, name: kebab(t.name) }), 'boundary', 240))
    .slice(0, 16);
  // Scales. Kebab the names so component refs (which we also kebab when
  // comparing in pruneInvalidComponentRefs) line up regardless of whether
  // the LLM emitted camelCase, Title_Case, etc.
  parsed.rounded = (parsed.rounded ?? [])
    .filter((s) => s.name && s.value)
    .map((s) => normaliseConfidence({ ...s, name: kebab(s.name) }))
    .slice(0, 8);
  parsed.spacing = (parsed.spacing ?? [])
    .filter((s) => s.name && s.value)
    .map((s) => normaliseConfidence({ ...s, name: kebab(s.name) }))
    .slice(0, 12);
  // Components. Kebab name AND keep ref-shaped property values untouched
  // here — the pruner normalises ref names on its own when comparing.
  parsed.components = (parsed.components ?? [])
    .filter((c) => c.name)
    .map((c) => withOptionalText(normaliseConfidence({ ...c, name: kebab(c.name) }), 'usage', 360))
    .slice(0, 24);
  // Audience / primary job: optional one-liners that open ## Overview.
  withOptionalText(parsed, 'audience', 300);
  withOptionalText(parsed, 'primaryJob', 240);
  // Business profile: validated, or dropped when the model gave nothing usable.
  const business = sanitizeBusinessProfile(parsed.business);
  if (business) parsed.business = business;
  else delete parsed.business;
  // Motion.
  if (parsed.motion) {
    parsed.motion = parsed.motion
      .filter((m) => m.name && m.value)
      .map((m) => normaliseConfidence({ ...m, name: kebab(m.name) }))
      .slice(0, 12);
    if (parsed.motion.length === 0) delete parsed.motion;
  }
  // Elevation — now required; always normalise, never delete.
  parsed.elevation = (parsed.elevation ?? [])
    .filter((e) => e.name && e.value)
    .map((e) => normaliseConfidence({ ...e, name: kebab(e.name) }))
    .slice(0, 8);
  // Shadows are effectively unobservable from a scrape (the branding profile
  // carries none, external-stylesheet box-shadows aren't inlined in the HTML,
  // and a screenshot can't yield exact values), so Gemini frequently returns no
  // elevation tokens despite the schema requiring them. Guarantee a usable scale
  // by synthesising one from the brand's visual weight — the same deterministic
  // inference the backfill script uses — so the Elevation & Depth section is
  // never empty and never scores as "missing".
  if (parsed.elevation.length === 0) {
    parsed.elevation = inferElevationScale(parsed.designStyles ?? []);
  }
  if (!parsed.elevationNotes?.trim()) {
    parsed.elevationNotes = inferredElevationNote(elevationWeightFor(parsed.designStyles ?? []));
  }
  // Lists.
  parsed.dos = (parsed.dos ?? []).slice(0, 10);
  parsed.donts = (parsed.donts ?? []).slice(0, 10);
  // Design styles enum.
  parsed.designStyles = (parsed.designStyles ?? [])
    .map((s) => s.trim().toLowerCase())
    .filter((s) => ALLOWED_STYLES.has(s));

  // Voice & content: trim long strings, drop the block if entirely empty.
  if (parsed.voiceAndContent) {
    const v = parsed.voiceAndContent;
    const trimmed = {
      ctaStyle: (v.ctaStyle ?? '').trim().slice(0, 400),
      headingTone: (v.headingTone ?? '').trim().slice(0, 400),
      copyDensity: (v.copyDensity ?? '').trim().slice(0, 400),
    };
    if (!trimmed.ctaStyle && !trimmed.headingTone && !trimmed.copyDensity) {
      delete parsed.voiceAndContent;
    } else {
      parsed.voiceAndContent = trimmed;
    }
  }

  // Imagery style: coerce treatment to allowed enum, fall back to 'mixed'.
  if (parsed.imageryStyle) {
    const raw = (parsed.imageryStyle.treatment ?? '').toString().trim().toLowerCase();
    const treatment = (ALLOWED_TREATMENTS.has(raw) ? raw : 'mixed') as ImageryTreatment;
    const notes = (parsed.imageryStyle.notes ?? '').trim().slice(0, 600);
    if (!notes) {
      delete parsed.imageryStyle;
    } else {
      parsed.imageryStyle = { treatment, notes };
    }
  }

  // Page patterns: clip section order, trim prose, drop block if entirely empty.
  if (parsed.pagePatterns) {
    const p = parsed.pagePatterns;
    const sectionOrder = (Array.isArray(p.sectionOrder) ? p.sectionOrder : [])
      .map((s) => (typeof s === 'string' ? kebab(s) : ''))
      .filter((s) => s.length > 0)
      .slice(0, 12);
    const heroPattern = (p.heroPattern ?? '').trim().slice(0, 400);
    const responsiveNotes = (p.responsiveNotes ?? '').trim().slice(0, 400);
    if (sectionOrder.length === 0 && !heroPattern && !responsiveNotes) {
      delete parsed.pagePatterns;
    } else {
      parsed.pagePatterns = { sectionOrder, heroPattern, responsiveNotes };
    }
  }

  // Drop or rewrite component property values that reference tokens we
  // don't have defined. The downstream @google/design.md linter's
  // broken-ref rule is severity='error', and every unresolved ref blocks
  // the auto-publish gate (errors === 0). LLMs reliably hallucinate
  // token names ~5-10% of the time ({colors.brand-blue} when the colors
  // block has `primary`), so we prune deterministically in-process
  // rather than relying on the prompt to never miss.
  //
  // The orphan resolver runs next; it creates refs to colors/typography/
  // rounded names that actually exist on the brand object (after our
  // kebab normalization above), so it never adds broken refs back.
  pruneInvalidComponentRefs(parsed);

  return parsed;
}

const COMPONENT_REF_PROPS = [
  'backgroundColor',
  'textColor',
  'typography',
  'rounded',
  'padding',
  'size',
  'height',
  'width',
  'borderColor',
  'outlineOffset',
] as const satisfies readonly (keyof ExtractedComponent)[];

// Match any {namespace.name} ref appearing in a string. Global so we can
// rewrite composite values like 'padding: "{spacing.xs} {spacing.lg}"'
// instead of treating the whole value as one ref. Inner whitespace is
// tolerated ('{ colors.primary }') because models trained on CSS often
// emit it. Name capture stops at whitespace or '}' so '{a.b c.d}' parses
// as two separate (malformed) refs rather than one with ' c.d' in the
// name.
const TOKEN_REF_GLOBAL_RE = /\{\s*([a-zA-Z][a-zA-Z0-9]*)\.\s*([^\s}]+)\s*\}/g;

function pruneInvalidComponentRefs(parsed: ExtractedBrand): void {
  // All token names are already kebab-cased in sanitize. Build the valid
  // ref set from those canonical names; the matcher below kebabs the
  // LLM-emitted name on lookup so case/format drift between the two
  // doesn't cause false rejections.
  const validRefs = new Set<string>();
  for (const c of parsed.colors) validRefs.add(`colors.${c.name}`);
  for (const t of parsed.typography) validRefs.add(`typography.${t.name}`);
  for (const r of parsed.rounded) validRefs.add(`rounded.${r.name}`);
  for (const s of parsed.spacing) validRefs.add(`spacing.${s.name}`);
  for (const m of parsed.motion ?? []) validRefs.add(`motion.${m.name}`);

  let prunedCount = 0;
  for (const comp of parsed.components) {
    for (const prop of COMPONENT_REF_PROPS) {
      const val = comp[prop];
      if (typeof val !== 'string') continue;
      // Reset lastIndex defensively — TOKEN_REF_GLOBAL_RE is shared.
      TOKEN_REF_GLOBAL_RE.lastIndex = 0;
      if (!TOKEN_REF_GLOBAL_RE.test(val)) continue; // direct value (hex, dimension) — leave alone

      let anyInvalid = false;
      const rewritten = val.replace(TOKEN_REF_GLOBAL_RE, (_full, namespace: string, name: string) => {
        const kebabName = kebab(name);
        const refKey = `${namespace}.${kebabName}`;
        if (validRefs.has(refKey)) {
          // Rewrite to canonical form (no whitespace, kebab name) so the
          // YAML emitter and downstream linter see the resolved shape.
          return `{${namespace}.${kebabName}}`;
        }
        anyInvalid = true;
        // Return the original match — we'll drop the whole prop below.
        return `{${namespace}.${name}}`;
      });

      if (anyInvalid) {
        comp[prop] = undefined;
        prunedCount++;
      } else if (rewritten !== val) {
        comp[prop] = rewritten;
      }
    }
  }
  if (prunedCount > 0) {
    console.log(
      `[gemini:sanitize] pruned ${prunedCount} unresolvable component token refs`,
    );
  }
}

/**
 * Normalize a hex color to canonical "#RRGGBB" uppercase form.
 * Accepts:
 *   - "#RGB"      → "#RRGGBB" (e.g. "#fff" → "#FFFFFF")
 *   - "#RRGGBB"   → "#RRGGBB" (uppercased)
 *   - "#RRGGBBAA" → "#RRGGBB" (alpha stripped — token YAML is opaque)
 * Returns null for any other shape so caller can drop the entry.
 */
function normalizeHex(hex: unknown): string | null {
  if (typeof hex !== 'string') return null;
  const cleaned = hex.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(cleaned)) return cleaned.toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(cleaned)) {
    const r = cleaned[1];
    const g = cleaned[2];
    const b = cleaned[3];
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  if (/^#[0-9a-fA-F]{8}$/.test(cleaned)) return cleaned.slice(0, 7).toUpperCase();
  return null;
}

function kebab(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

/** Exposed for tests: the post-parse normaliser applied to every extraction. */
export const sanitizeExtractedBrand = sanitize;
