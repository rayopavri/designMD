/**
 * Author step: generate a canonical Google DESIGN.md file.
 *
 * Output format:
 *   1. YAML front-matter (--- delimited): version, name, tagline, description,
 *      tone, color-scheme, colors, typography, rounded, spacing, motion, components.
 *   2. Markdown body sections in canonical order:
 *      ## Overview → ## Colors → ## Typography → ## Layout
 *      → ## Elevation & Depth → ## Shapes → ## Components → ## Do's and Don'ts
 *
 * We pre-build the YAML front-matter from the extracted brand JSON (avoids
 * model drift on YAML syntax) and ask the model only to write the prose body.
 * This is more reliable than asking it to emit YAML, and keeps the token
 * authority deterministic.
 *
 * Provider: Gemini 3.1 Flash-Lite direct — single provider, no fallback.
 * Same GEMINI_API_KEY billing surface as extraction. The per-call timeout
 * (AUTHOR_TIMEOUT_MS) is sized to fit inside the author worker's 300s Pro
 * budget so a hang aborts cleanly and failJob() can mark the row failed;
 * transient 429s are retried inside generateTextFromGemini (withGeminiRetry)
 * and, at the job level, by QStash + the supervisor. Companion-prompt worker
 * stays on Anthropic Sonnet because its task is shorter and more
 * voice-sensitive.
 */
import { dump as yamlDump } from 'js-yaml';
import {
  generateTextFromGemini,
  type ExtractedBrand,
  type ExtractedColor,
  type ExtractedTypography,
  type ExtractedMotion,
  type ExtractedElevation,
} from './gemini';
import { safePerfDiagnosticValue } from '@/lib/security/diagnostics';
import type { AuthorFacts } from '@/lib/generator/measure-analysis';
import { findDosAndDontsTable } from './dos-and-donts';
import { appendKnownGaps } from './known-gaps';
import {
  buildProvenanceHeader,
  countTokenConfidence,
  isEnglish,
  languageName,
  normalizePageLanguage,
  type Provenance,
} from './provenance';

export const SYSTEM_PROMPT = `You write the markdown body of canonical Google DESIGN.md files.

The reader is an AI coding agent (Claude, Cursor, Lovable, Figma Make) that uses the
DESIGN.md to apply a brand's design language to every component it generates. The reader
already has the structured tokens in YAML front-matter; your job is to write the prose that
gives the tokens human-readable rationale and context.

You will be given:
- The structured tokens (already in YAML), so you can reference token names accurately.
- The brand's extracted overview, audience, primaryJob, layout notes, elevation notes,
  shapes notes, dos/donts.
- Per-token usage boundaries (colors[].boundary, typography[].boundary) and per-component
  usage guidance (components[].usage), when the extractor observed them.
- Optional: voiceAndContent (CTA + heading + copy style), imageryStyle (treatment + notes),
  pagePatterns (section order, hero pattern, responsive behaviour).
- Per-token confidence flags (observed vs inferred) on colors / typography / components.
- The raw scraped markdown for grounding.

Produce ONLY the markdown body (no YAML, no --- delimiters). Use this exact section order
and headings:

## Overview

<If audience or primaryJob is given, open with a product brief: one sentence on who uses
the product (from audience) and what the UI must do for them (from primaryJob), using only
the fields that are given. If both are null, skip the brief — do not invent an audience.
Then 2 sentences on visual vibe, brand tone, emotional response. Plain English, designer
voice. No tokens here.>

<Signature moment (optional): only when the brand context or measured facts clearly show
the one place the brand spends its visual boldness (e.g. pagePatterns.heroPattern describes
a saturated hero, a display typography level is reserved for oversized hero type, or one
colour's boundary keeps a distinctive accent to a single element), add one sentence naming
that element, e.g. "The signature moment is <the element>; everything around it stays
restrained." Name the element only — no token names or values. If nothing in the inputs clearly
shows one, omit the sentence; do not invent a signature moment.>

## Colors

<1 short intro paragraph explaining the color strategy.>

<One bullet per color token in the YAML: name, hex, then one sentence naming the exact
elements that use it, e.g. "Primary (#1A1C1E): headlines and the main navigation links.">

<When a color has a boundary, end its bullet with that observed scope as a short "keep it
to" clause: "Primary (#1B4DFF): CTAs and active states. Keep it to interactive elements."
Only state boundaries that are given — do not invent one, and do not turn an observed
scope into a broader prohibition.>

<For any color whose source token has confidence: "inferred", append "(inferred)" to the
bullet's role label, e.g. "Primary (inferred) (#1A1C1E): Deep ink for headlines." Skip the
annotation when confidence is "observed" or missing — only mark the ones that are guesses.>

## Typography

<1-2 sentence intro on font choices and rationale.>

<Bulleted list of key typography levels. Reference families and roles, NOT exhaustive
sizes — the tokens have those. Apply the same "(inferred)" rule as Colors. When a level has
a boundary, add that observed scope as a short "keep it to" clause, e.g. "display-lg: hero
and page titles. Keep it to page-level headings." Do not broaden it into a prohibition.>

<When measured facts are given: name the scale ratio (typeScale), the letter-spacing at
display sizes (tracking, in em), and for each family where it is served from (fonts[].source).
When a family is not on Google Fonts (Adobe Fonts, Monotype, Hoefler&Co, or a self-hosted
commercial face), add one "Free fallback (suggested): <closest Google Fonts family>" line.>

## Layout

<1 short paragraph on grid + spacing strategy (base unit, content max width, columns).
Then a "Purpose | Token | Value" table mapping each spacing token in the YAML to what it
spaces, e.g. "| Inside buttons | \`{spacing.sm}\` | 8px |", "| Between page sections |
\`{spacing.3xl}\` | 96px |". Only tokens that exist in the YAML. When pagePatterns is
provided, add one line with the observed section order and one on the hero composition.
When ## Responsive is written, breakpoint detail goes there; otherwise add one line on
how the layout adapts on small screens.>

## Elevation & Depth

<The elevation YAML key is always present (at minimum sm/md/lg). Open with one sentence
naming the shadow weight — e.g. "Subtle single-layer shadows across three levels." Then
list each token's use case: "elevation.sm — card lift; elevation.md — dropdown/popover;
elevation.lg — modal/drawer overlay." When measured elevation levels are given, quote each
level's exact shadow string in backticks next to its token. When measured elevation is
flat, open with the flat rule instead ("Flat: no shadows on the page; surfaces separate by
border and background colour") and say the elevation tokens are only for floating layers
(menus, dialogs). If elevationNotes states the values were inferred, note that briefly.>

## Shapes

<1-2 paragraphs on radius philosophy. Reference the rounded scale.>

## Components

> **Note:** This spec was generated from a website scrape and contains visual approximations.
> For production use, add a deep reference to each component pointing to its authoritative
> source (Storybook story, metadata file, or component spec):
> \`→ Deep reference: src/components/Button/metadata.ts\`

<For each major component listed in the YAML, a ### subheading, 1-2 sentences on its
anatomy (token names) and its "use when" rule, then a "State | Change" table with rows for
Default, Hover, Focus and Disabled (plus Active/Selected/Error when they apply). Use the
measured interaction states when given; mark any state they do not show "(inferred)" and
keep it conservative, e.g. "| Disabled (inferred) | 50% opacity, no hover change |". When
the component has a usage field, base its "use when" rule on that observed use; do not
invent rules for when to use a different component.>

## Do's and Don'ts

<A 2-column table with 8 data rows when the inputs support that many, and never fewer than 5:
do not pad it with rows that only restate a token's value. Every row MUST reference at least one
specific token name from the YAML (e.g. \`{colors.primary}\`, \`elevation.md\`,
\`rounded.full\`, \`typography.body-sm\`). Do not write abstract rules without a token
anchor — they add no value to a codegen agent. Draw from the dos/donts arrays in the
brand context and synthesise further rows from token relationships, component states,
and spacing patterns visible in the YAML.>

| Do | Don't |
| --- | --- |
| <specific rule> | <opposite> |
| ... | ... |

## Motion  (optional — only when listed in "Write these optional sections")

<3-5 bullets from the measured motion: duration tokens (fast/base/slow in ms), the easing
curves with their names, which properties animate, and whether prefers-reduced-motion is
respected. If the site animates without reduced-motion rules, add: "Wrap every transition
in a prefers-reduced-motion check (deviation: the source site does not).">

## Responsive  (optional — only when listed)

<Write exactly one table, in this shape, one row per measured breakpoint (smallest first), using the measured widths, never the example's:

| Breakpoint | Width | What changes |
| --- | --- | --- |
| Phone | below <smallest measured breakpoint>px | Header links collapse to a menu button; H1 drops from 64px to 36px; cards stack 1 per row |

Every row must say what changes in the layout (navigation, columns, spacing, type size).
Take the changes from \`mobile.rows\` when given, else from pagePatterns; when neither covers a
breakpoint, write the likely change followed by "(inferred)". Never a bare list of widths.
Code adds a separate measured desktop-vs-phone comparison above your table: never write a
Desktop/Mobile or Desktop/Phone comparison table yourself. One line on fluid type when
fluidType is true. Never contradict \`mobile.rows\`.>

## Accessibility  (optional — only when listed)

<Code adds the contrast, focus and touch-target bullets after you write, from the
measurements. Write only 1-4 bullets on the rest: landmarks, heading structure, alt text
and form labels, using the measured accessibility facts, and say what the brand does well.
Always include the rule: "Never rely on colour alone to signal state (errors, success,
selection, links): pair the colour with text or an icon." Only if a measured fact explicitly
shows the source site signals state by colour alone, add a "Deviation:" bullet naming where
it does and what to pair the colour with; never infer this from the palette or the prose.
Do not write contrast ratios, focus or touch-target rules yourself.>

## Content Style

<Required when voiceAndContent is provided; if not provided, write a single line:
"No distinct voice patterns observed — match the brand tone described in Overview." Otherwise,
3 short paragraphs OR bullets covering:
- CTA style — how button labels read (verb form, casing, length).
- Heading tone — how headlines are phrased (benefit-led, declarative, etc.).
- Copy density — paragraph rhythm, bullet usage, whitespace.
- Observed examples — only when measured \`copy.quotes\` are given: quote up to 4 short lines
  exactly as written (fewer if fewer are given; never pad), each labelled by role, e.g.
  Heading: "<exact text>" or CTA: "<exact text>". Include a heading from \`copy.quotes.h1\` or
  \`copy.quotes.headings\` when given. CTA lines come only from \`copy.quotes.ctas\`, never from
  \`copy.quotes.nav\`; label a line as an error, empty state or confirmation only if the quoted
  text plainly is one. Skip any role with no observed line, and skip this bullet entirely
  without measured copy. Never write example copy that was not observed.>

## Imagery & Icons

<Required when imageryStyle is provided; if not provided, write a single line:
"No distinctive imagery observed — defer to the brand's existing asset library." Otherwise,
1 short paragraph describing the treatment (photographic / illustrated / isometric /
abstract / minimal-icons / mixed) plus icon shape language, illustration style, photo
treatment, and any logo lockup constraints from the imageryStyle.notes field.>

## Brand Assets & Channels  (optional — only when listed)

<2-4 bullets from brandAssets only: theme-color (the browser UI colour; name the matching
colour token if one equals it), whether a web app manifest exists, the social/share image,
and the official channels in socials (list the domains, e.g. "x.com, linkedin.com"). No
invented channels or URLs.>

RULES:
- No emojis. No marketing copy. No "stunning", "beautiful", "modern".
- Reference token names (e.g. \`{colors.primary}\` or "primary") rather than restating hex
  values whenever possible — the YAML is the source of truth.
- The reader is an LLM; write like you'd write to a junior dev.
- Section order is fixed: Overview → Colors → Typography → Layout → Elevation & Depth →
  Shapes → Components → Do's and Don'ts → [Motion] → [Responsive] → [Accessibility] →
  Content Style → Imagery & Icons → [Brand Assets & Channels]. Bracketed sections are
  written only when the prompt lists them under "Write these optional sections"; never
  write one that is not listed. Write their headings without the "(optional …)" note.
- DO NOT output YAML or --- delimiters. Just the markdown body.

BEFORE YOU FINISH, verify your output contains ALL EIGHT of these headings,
in this exact form and order. NEVER omit any of them. Even if the brand
gives you weak signal for a section, write at least 1-2 factual sentences.

REQUIRED HEADINGS CHECKLIST:
  [ ] ## Overview
  [ ] ## Colors
  [ ] ## Typography
  [ ] ## Layout
  [ ] ## Elevation & Depth
  [ ] ## Shapes
  [ ] ## Components
  [ ] ## Do's and Don'ts

If voiceAndContent or imageryStyle are provided in the brand context, ALSO include:
  [ ] ## Content Style
  [ ] ## Imagery & Icons

The "## Do's and Don'ts" section MUST include a markdown table with at least
5 rows (8 when the inputs support them) of concrete, specific guidance (not abstract preferences).`;

export interface DesignMdInput {
  brand: ExtractedBrand;
  url: string;
  scrapedMarkdown: string;
  /** Optional: derived prohibitions to weave into the Do's and Don'ts section. */
  derivedDonts?: string[];
  /** On re-runs: free-text editor feedback about what was wrong last time. Folded into the
   *  prose + token rationale so the write-up reflects the correction. */
  userFeedback?: string | null;
  /** The page's declared language tag (e.g. "fr"), when known. */
  language?: string | null;
  /** Facts measured in the live browser (copy, accessibility, motion,
   *  breakpoints, absences). When present, replaces most of the raw page text. */
  measuredFacts?: AuthorFacts | null;
  /** Where the tokens came from; written as comments atop the front matter. */
  provenance?: Omit<Provenance, 'tokensObserved' | 'tokensRated' | 'measured'>;
}

const MAX_OUTPUT_TOKENS = 16_384;

export interface GeneratedDesignMd {
  /** The full file: YAML front-matter + markdown body. */
  content: string;
  /** Just the YAML token block we constructed (for reviewer inspection). */
  yamlFrontMatter: string;
}

export async function generateDesignMd(input: DesignMdInput): Promise<GeneratedDesignMd> {
  const yaml = buildYamlFrontMatter(input.brand);
  const body = appendKnownGaps(
    insertResponsiveFacts(
      insertAccessibilityFacts(
        appendReservedStatusRows(await generateMarkdownBody(input, yaml), input.brand.colors),
        input.measuredFacts ?? null,
      ),
      input.measuredFacts ?? null,
    ),
    input.measuredFacts ?? null,
  );

  const header = input.provenance
    ? buildProvenanceHeader({ ...input.provenance, ...tokenCounts(input.brand), measured: Boolean(input.measuredFacts) })
    : '';
  const content = `---\n${header}${yaml}---\n\n${body.trim()}\n`;
  return { content, yamlFrontMatter: yaml };
}

function tokenCounts(brand: ExtractedBrand): { tokensObserved: number; tokensRated: number } {
  const { observed, rated } = countTokenConfidence(brand);
  return { tokensObserved: observed, tokensRated: rated };
}

// ─── YAML construction (deterministic, no AI) ───────────────

export function buildYamlFrontMatter(brand: ExtractedBrand): string {
  const obj: Record<string, unknown> = {
    version: 'alpha',
    name: brand.name,
  };
  if (brand.tagline?.trim()) {
    obj.tagline = brand.tagline.trim();
  }
  if (brand.shortDescription?.trim()) {
    obj.description = brand.shortDescription.trim();
  }
  if (brand.brandTone?.trim()) {
    obj.tone = brand.brandTone.trim();
  }
  const isDark = brand.designStyles?.includes('dark-mode');
  if (isDark !== undefined) {
    obj['color-scheme'] = isDark ? 'dark' : 'light';
  }

  if (brand.colors.length > 0) {
    obj.colors = mapFromList(brand.colors, (c: ExtractedColor) => [c.name, c.hex]);
  }

  if (brand.typography.length > 0) {
    obj.typography = mapFromList(brand.typography, (t: ExtractedTypography) => [
      t.name,
      buildTypographyEntry(t),
    ]);
  }

  if (brand.rounded.length > 0) {
    obj.rounded = mapFromList(brand.rounded, (s) => [s.name, s.value]);
  }

  if (brand.spacing.length > 0) {
    obj.spacing = mapFromList(brand.spacing, (s) => [s.name, s.value]);
  }

  if (brand.components.length > 0) {
    const cmpMap: Record<string, Record<string, string>> = {};
    for (const c of brand.components) {
      const props: Record<string, string> = {};
      if (c.backgroundColor) props.backgroundColor = c.backgroundColor;
      if (c.textColor) props.textColor = c.textColor;
      if (c.typography) props.typography = c.typography;
      if (c.rounded) props.rounded = c.rounded;
      if (c.padding) props.padding = c.padding;
      if (c.size) props.size = c.size;
      if (c.height) props.height = c.height;
      if (c.width) props.width = c.width;
      if (c.borderColor) props.borderColor = c.borderColor;
      if (c.outlineOffset) props.outlineOffset = c.outlineOffset;
      if (Object.keys(props).length > 0) cmpMap[c.name] = props;
    }
    if (Object.keys(cmpMap).length > 0) obj.components = cmpMap;
  }

  if (brand.motion && brand.motion.length > 0) {
    obj.motion = mapFromList(brand.motion, (m: ExtractedMotion) => [m.name, m.value]);
  }

  if (brand.elevation && brand.elevation.length > 0) {
    obj.elevation = mapFromList(brand.elevation, (e: ExtractedElevation) => [e.name, e.value]);
  }

  // YAML dump with consistent quoting (hex strings need quotes per spec).
  const yaml = yamlDump(obj, {
    quotingType: '"',
    forceQuotes: false,
    lineWidth: 100,
    noRefs: true,
    sortKeys: false,
  });
  return markInferredTokens(yaml, brand);
}

/** Token groups whose entries carry an observed/inferred confidence flag. */
const RATED_GROUPS = ['colors', 'typography', 'rounded', 'spacing', 'components'] as const;

/**
 * Adds a "# inferred" YAML comment to each token the extractor guessed from
 * the screenshot rather than read from the site's CSS, so the file itself
 * says which values to double-check. Comments leave the parsed YAML (and the
 * linter's view of it) unchanged.
 */
export function markInferredTokens(yaml: string, brand: ExtractedBrand): string {
  const inferred = new Map<string, Set<string>>();
  for (const group of RATED_GROUPS) {
    const names = new Set(
      ((brand[group] ?? []) as ReadonlyArray<{ name: string; confidence?: string }>)
        .filter((t) => t.confidence === 'inferred')
        .map((t) => t.name),
    );
    if (names.size > 0) inferred.set(group, names);
  }
  if (inferred.size === 0) return yaml;

  let section: string | null = null;
  return yaml
    .split('\n')
    .map((line) => {
      const top = /^([A-Za-z][\w-]*):/.exec(line);
      if (top) {
        section = top[1];
        return line;
      }
      const entry = /^  (?:"([^"]+)"|'([^']+)'|([^\s:#'"][^:#]*?)):(?=\s|$)/.exec(line);
      if (!entry || !section) return line;
      const name = entry[1] ?? entry[2] ?? entry[3];
      if (!inferred.get(section)?.has(name)) return line;
      return `${line} # inferred`;
    })
    .join('\n');
}

function mapFromList<T>(
  list: T[],
  toEntry: (item: T) => [string, unknown],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const item of list) {
    const [k, v] = toEntry(item);
    if (k && v !== undefined && v !== null) out[k] = v;
  }
  return out;
}

function buildTypographyEntry(t: ExtractedTypography): Record<string, unknown> {
  const out: Record<string, unknown> = {
    fontFamily: t.fontFamily,
    fontSize: t.fontSize,
  };
  if (t.fontWeight) out.fontWeight = t.fontWeight;
  const lineHeight = specValue(t.lineHeight, true);
  if (lineHeight) out.lineHeight = lineHeight;
  const letterSpacing = specValue(t.letterSpacing, false);
  if (letterSpacing) out.letterSpacing = letterSpacing;
  if (t.fontFeature) out.fontFeature = t.fontFeature;
  return out;
}

/**
 * Keeps a typography value only if the DESIGN.md spec accepts it: CSS
 * keywords such as "normal" (which the computed styles report) are lint
 * errors, so they are dropped; a bare 0 becomes 0px. lineHeight may also be a
 * unitless multiplier. Percentages are lint errors too (only px, rem and em
 * are allowed) but convert exactly: -4% letter spacing is -0.04em, and a 120%
 * line height is the multiplier 1.2.
 */
export function specValue(v: string | number | null | undefined, unitlessOk: boolean): string | number | null {
  if (v === null || v === undefined || v === '') return null;
  const text = String(v).trim();
  if (/^-?(\d+\.?\d*|\.\d+)(px|em|rem)$/i.test(text)) return typeof v === 'number' ? v : text;
  const percent = /^(-?(?:\d+\.?\d*|\.\d+))%$/.exec(text);
  if (percent) {
    const ratio = Number((Number(percent[1]) / 100).toFixed(4));
    if (ratio === 0) return '0px';
    return unitlessOk ? String(ratio) : `${ratio}em`;
  }
  if (/^-?(\d+\.?\d*|\.\d+)$/.test(text)) {
    if (unitlessOk) return typeof v === 'number' ? v : text;
    return Number(text) === 0 ? '0px' : null;
  }
  return null;
}

// ─── Markdown body generation (Sonnet) ──────────────────────

async function generateMarkdownBody(input: DesignMdInput, yaml: string): Promise<string> {
  const text = await callAuthorModel(buildAuthorUserPrompt(input, yaml));

  // Strip any accidental leading YAML or H1 the model may have emitted, plus
  // any Markdown code-fence wrapper (e.g. ```markdown ... ```) that Gemini
  // sometimes wraps responses in.
  return text
    .replace(/^```(?:markdown|md)?\s*\n/i, '')
    .replace(/\n```\s*$/i, '')
    .replace(/^---[\s\S]*?---\s*/m, '')
    .replace(/^#\s+[^\n]+\n+/m, '')
    .trim();
}

/**
 * The author user prompt: data blocks first (YAML, brand JSON, measured facts,
 * scraped page), then the task instruction last, so the model reads the
 * instruction right before it writes.
 */
export function buildAuthorUserPrompt(input: DesignMdInput, yaml: string): string {
  const { brand } = input;

  // Compact JSON: indentation is pure token cost.
  const summary = JSON.stringify(
    {
      name: brand.name,
      tagline: brand.tagline,
      overview: brand.overview,
      audience: brand.audience ?? null,
      primaryJob: brand.primaryJob ?? null,
      brandTone: brand.brandTone,
      designStyles: brand.designStyles,
      layoutNotes: brand.layoutNotes,
      elevationNotes: brand.elevationNotes,
      shapesNotes: brand.shapesNotes,
      dos: brand.dos,
      donts: [...brand.donts, ...(input.derivedDonts ?? [])],
      colorsByName: brand.colors.map((c) => ({
        name: c.name,
        hex: c.hex,
        rationale: c.rationale,
        boundary: c.boundary ?? null,
        confidence: c.confidence,
      })),
      typographyByName: brand.typography.map((t) => ({
        name: t.name,
        fontFamily: t.fontFamily,
        rationale: t.rationale,
        boundary: t.boundary ?? null,
        confidence: t.confidence,
      })),
      components: brand.components.map((c) => ({ name: c.name, usage: c.usage ?? null })),
      elevation: brand.elevation ?? null,
      voiceAndContent: brand.voiceAndContent ?? null,
      imageryStyle: brand.imageryStyle ?? null,
      pagePatterns: brand.pagePatterns ?? null,
    },
  );

  return [
    `URL: ${input.url}`,
    `Brand: ${brand.name}`,
    '',
    'YAML front-matter (the source of truth — your prose references these token names):',
    '```yaml',
    yaml,
    '```',
    '',
    'Extracted brand context (use this for the prose):',
    '```json',
    summary,
    '```',
    input.derivedDonts && input.derivedDonts.length > 0
      ? `\nDerived WCAG-derived donts to fold into Do's and Don'ts (paraphrase, don't drop):\n${input.derivedDonts.map((d) => `- ${d}`).join('\n')}`
      : '',
    pageLanguageInstruction(input.language),
    input.userFeedback
      ? `\nUSER-REPORTED ISSUE FROM THE PREVIOUS RUN (address this directly in the prose and token rationale):\n${input.userFeedback}`
      : '',
    ...(input.measuredFacts ? measuredFactsBlock(input.measuredFacts) : []),
    '',
    'Source page (scraped markdown, truncated):',
    '```',
    // With measured copy facts the page text is only for context, so a short
    // excerpt does; without them ~10k chars (~2.5k tokens) grounds the voice.
    input.scrapedMarkdown.slice(0, input.measuredFacts?.copy ? MEASURED_MARKDOWN_CHARS : 10_000),
    '```',
    '',
    AUTHOR_TASK_INSTRUCTION,
  ]
    .filter(Boolean)
    .join('\n');
}

/** The closing task instruction; always the last line of the author user prompt. */
export const AUTHOR_TASK_INSTRUCTION =
  'TASK: using the data above, write the DESIGN.md markdown body in the section order and rules of the system prompt. ' +
  'Produce the markdown body only — no YAML, no --- delimiters, no preamble. Start with `## Overview`.';

/** Page text kept for context when measured copy facts are present. */
const MEASURED_MARKDOWN_CHARS = 3_000;

/** Measured facts for the author prompt, with how to use them. */
export function measuredFactsBlock(facts: AuthorFacts): string[] {
  const { sections = [], ...rest } = facts;
  return [
    '',
    'Measured on the live page (facts, not guesses — never contradict them):',
    '```json',
    JSON.stringify(rest),
    '```',
    sections.length > 0
      ? `Write these optional sections (and no others): ${sections.map((s) => `## ${s}`).join(', ')}.`
      : 'Write no optional sections (no Motion, Responsive, Accessibility or Brand Assets & Channels).',
    'How to use the measured facts:',
    '- ## Content Style: base casing, CTA verbs, sentence length and person on `copy`, and quote',
    '  up to 4 of `copy.quotes` exactly as written (fewer if fewer are given; never pad), including a',
    '  heading when given. Label each by role (Heading, CTA, error, empty state, confirmation); CTA only',
    '  for lines from `copy.quotes.ctas`, never nav items. Do not invent example copy.',
    '- ## Layout: name the spacing base unit and content width when given.',
    '- ## Typography: name the typeScale ratio (e.g. "Major Third, 1.25"), the display tracking and',
    '  each family\'s source from `fonts`. When a YAML typography level has `fontFeature`, say which',
    '  features it switches on and where they show (e.g. stylistic set ss01 on headings, tabular',
    '  figures on prices), and tell the reader to keep them.',
    '- ## Elevation & Depth: quote `elevation.levels[].shadow` exactly, or state the flat rule.',
    '- ## Components: build each state table from `states` (selector, state, changes). Each rule',
    '  names the `component` it matched (button, input or link): put it only in that component\'s',
    '  table, and never present a link rule as a button state.',
    '- Motion, breakpoints and accessibility go in their own sections when listed above;',
    '  otherwise mention them in one line under Components or Layout.',
    '- Accessibility: never copy a failing contrast pair into any rule elsewhere in the document.',
    '- Every sentence in `absent` was checked and not found: state it plainly where it belongs',
    '  (e.g. Elevation & Depth: "No shadows: depth comes from borders.") and never describe the',
    '  missing thing as if it existed.',
  ];
}

/**
 * Append WCAG-derived "don't" rows to the Do's and Don'ts table.
 *
 * These are produced by the @google/design.md linter AFTER the markdown body
 * is generated, so they cannot be passed to the author model. Instead we
 * splice them in programmatically with a ⚠️ WCAG prefix so they are clearly
 * distinguished from the AI-inferred rows.
 *
 * Each derivedDont looks like:
 *   "Avoid the combination at button-primary: white on #FF0000 fails WCAG AA"
 *
 * Resulting row appended to the table:
 *   | ⚠️ WCAG: `button-primary` — white on #FF0000 fails WCAG AA | Verify all text-on-colour pairs with a contrast checker before shipping |
 */
export function appendWcagRows(markdown: string, derivedDonts: string[]): string {
  if (derivedDonts.length === 0) return markdown;

  const table = findDosAndDontsTable(markdown);
  if (!table) return markdown;
  const { insertOffset } = table;

  const newRows = derivedDonts
    .map((dont) => {
      const safe = escapeTableCell(dont);
      return `\n| ⚠️ WCAG: ${safe} | Verify this colour combination with a contrast checker before shipping |`;
    })
    .join('');

  return markdown.slice(0, insertOffset) + newRows + markdown.slice(insertOffset);
}

/** Backslashes first: otherwise text that already has `\|` would end the cell. */
function escapeTableCell(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
}

// Status color token names whose meaning is a signal. Using them decoratively
// trains users to ignore them, so every DESIGN.md that defines one states the
// reservation explicitly — deterministically, not left to the author model.
const STATUS_COLOR_PATTERN = /^(error|danger|success|warning|caution|info)$/;
const STATUS_MEANING: Record<string, string> = {
  error: 'errors and failed states',
  danger: 'errors and destructive states',
  success: 'success and completed states',
  warning: 'warnings and at-risk states',
  caution: 'warnings and at-risk states',
  info: 'neutral system information',
};

/**
 * Appends a "reserved for status" row to the Do's and Don'ts table for each
 * base status color (error, success, warning, info, …) defined in the YAML,
 * unless the table already reserves that token. No-op when the section or its
 * table is missing.
 */
export function appendReservedStatusRows(
  markdown: string,
  colors: ReadonlyArray<Pick<ExtractedColor, 'name' | 'confidence'>>,
): string {
  // Inferred status roles are guesses about meaning; an exclusive rule built
  // on a guess can contradict the source site, so only observed (or unrated)
  // status tokens get one.
  const statusNames = [
    ...new Set(colors.filter((c) => c.confidence !== 'inferred').map((c) => c.name)),
  ].filter((name) => STATUS_COLOR_PATTERN.test(name));
  if (statusNames.length === 0) return markdown;

  const table = findDosAndDontsTable(markdown);
  if (!table) return markdown;
  const { section, insertOffset } = table;

  // Already reserved if a single table cell names the token AND restricts it.
  const cells = section.split('\n').flatMap((line) => line.split(/(?<!\\)\|/));
  const missing = statusNames.filter((name) => {
    const token = `{colors.${name}}`;
    return !cells.some((cell) => cell.includes(token) && /\b(reserv\w*|only)\b/i.test(cell));
  });
  if (missing.length === 0) return markdown;

  const newRows = missing
    .map(
      (name) =>
        `\n| Reserve \`{colors.${name}}\` for ${STATUS_MEANING[name]} only | Don't use \`{colors.${name}}\` for branding, decoration, or emphasis — it stops reading as a signal |`,
    )
    .join('');
  return markdown.slice(0, insertOffset) + newRows + markdown.slice(insertOffset);
}

const REQUIRED_HEADINGS = [
  '## Overview',
  '## Colors',
  '## Typography',
  '## Layout',
  '## Elevation & Depth',
  '## Shapes',
  "## Do's and Don'ts",
  '## Components',
] as const;

function logMissingHeadings(provider: string, text: string): void {
  const missing = REQUIRED_HEADINGS.filter((h) => !text.includes(h));
  if (missing.length > 0) {
    console.warn(
      `[generate-design-md] provider=${safePerfDiagnosticValue('provider', provider)} output missing required headings: ${missing.join(', ')}`,
    );
  }
}

// Author worker runs on Vercel Pro with Fluid Compute, maxDuration=300s and a
// 290s watchdog; lint + scoring + DB writes after this call need ~10s, so the
// Gemini call must abort with margin to spare. 150s is the ceiling, not the
// target: with LOW thinking (see gemini.ts) and the trimmed prompt below,
// normal author latency is ~8-20s. A genuine hang aborts at 150s so failJob()
// runs in-process — well before the 290s watchdog and the 300s SIGKILL.
const AUTHOR_TIMEOUT_MS = 150_000;

/**
 * Author-model call: Gemini 3.1 Flash-Lite direct, single provider.
 *
 * generateTextFromGemini applies AUTHOR_TIMEOUT_MS via AbortSignal and retries
 * transient 429s internally (withGeminiRetry). A genuine hang aborts at the
 * timeout and surfaces as a failure, which QStash + the supervisor re-run; the
 * worker's 290s watchdog is the ultimate backstop.
 */
async function callAuthorModel(userPrompt: string): Promise<string> {
  const res = await generateTextFromGemini({
    systemPrompt: SYSTEM_PROMPT,
    userPrompt,
    timeoutMs: AUTHOR_TIMEOUT_MS,
    maxOutputTokens: MAX_OUTPUT_TOKENS,
    temperature: 0.4,
  });
  console.log(
    `[generate-design-md] gemini-direct model=${safePerfDiagnosticValue('model', res.modelUsed)} ${res.latencyMs}ms chars=${res.content.length}`,
  );
  const text = res.content.trim();
  if (!text) throw new Error('Gemini direct returned empty markdown body');
  logMissingHeadings('gemini-direct', text);
  return text;
}

/**
 * The DESIGN.md is written in English so every tool reads it the same way,
 * but a non-English site's voice must not be described as if it were English.
 * Returns '' for English or unknown pages.
 */
export function pageLanguageInstruction(language: string | null | undefined): string {
  const tag = normalizePageLanguage(language);
  if (!tag || isEnglish(tag)) return '';
  const name = languageName(tag);
  return [
    '',
    `PAGE LANGUAGE: the site's content is in ${name} (${tag}). Keep writing this DESIGN.md in English, and:`,
    `- In ## Overview, say the site's copy is in ${name}.`,
    `- In ## Content Style, describe how the voice works in ${name} (casing, formality, typical length) and quote any example labels or headings exactly as they appear on the page, in ${name}. Do not translate them or describe the copy as English.`,
    `- Typography advice must keep the characters ${name} needs (accents, scripts) in mind.`,
  ].join('\n');
}

/**
 * The measured accessibility results as DESIGN.md bullets. Written in code,
 * not by the model, so a failing pair is never copied as a rule and every
 * failure comes with what to use instead.
 */
export function accessibilityLines(facts: AuthorFacts): string[] {
  const a = facts.accessibility;
  const lines: string[] = [];
  const pairs = a.contrast;
  if (pairs.length > 0) {
    const passing = pairs.filter((p) => p.passes).length;
    // Pairs arrive most frequent first.
    const main = pairs[0];
    lines.push(
      `Contrast: ${passing} of ${pairs.length} measured text colour pairs pass WCAG AA; the most common, \`${main.fg}\` on \`${main.bg}\`, is ${main.ratio}:1.`,
    );
  }
  for (const f of facts.contrastFixes ?? []) {
    const size = f.large ? 'large text' : 'text under 24px';
    lines.push(
      f.fixedFg
        ? `Deviation: \`${f.fg}\` on \`${f.bg}\` is ${f.ratio}:1 on the source site and fails AA for ${size}; use \`${f.fixedFg}\` (${f.fixedRatio}:1) instead.`
        : `Deviation: \`${f.fg}\` on \`${f.bg}\` is ${f.ratio}:1 on the source site and fails AA for ${size}; use the main text colour on this background instead.`,
    );
  }
  if (a.focusVisible === true) {
    lines.push('Focus: the CSS defines :focus-visible styles; keep a visible focus ring on every interactive element.');
  } else if (a.focusVisible === false) {
    lines.push('Deviation: the source CSS has no :focus-visible styles; add a 2px outline in the primary colour, offset 2px, on every interactive element.');
  }
  if (a.outlineRemoved > 0 && a.focusVisible !== true) {
    lines.push(`Deviation: ${a.outlineRemoved} CSS rule(s) remove the focus outline; do not copy \`outline: none\` without a replacement ring.`);
  }
  if (a.smallTargets && a.smallTargets.total > 0) {
    const { small, total } = a.smallTargets;
    lines.push(
      small > 0
        ? `Touch targets: ${small} of ${total} interactive elements are under 24×24px on the source site; make every target at least 24×24px (44×44px for primary touch actions).`
        : `Touch targets: all ${total} measured interactive elements are at least 24×24px; keep primary touch actions at 44×44px or larger.`,
    );
  }
  return lines;
}

/** The desktop-vs-phone comparison as a markdown table, written in code. */
export function mobileTable(facts: AuthorFacts | null): string {
  const mobile = facts?.mobile;
  if (!mobile || mobile.rows.length === 0) return '';
  return [
    `Measured on the live page at 1440px and at ${mobile.viewport}px:`,
    '',
    `| | Desktop (1440px) | Phone (${mobile.viewport}px) |`,
    '| --- | --- | --- |',
    ...mobile.rows.map((r) => `| ${escapeTableCell(r.aspect)} | ${escapeTableCell(r.desktop)} | ${escapeTableCell(r.mobile)} |`),
  ].join('\n');
}

/** Puts the measured desktop-vs-phone table at the top of the Responsive section. */
export function insertResponsiveFacts(markdown: string, facts: AuthorFacts | null): string {
  const table = mobileTable(facts);
  if (!table) return markdown;
  const m = /^## (?:Responsive|Breakpoints)[^\n]*\n/m.exec(markdown);
  if (!m) return markdown;
  const at = m.index + m[0].length;
  const next = markdown.slice(at).search(/^## /m);
  const end = next === -1 ? markdown.length : at + next;
  const body = stripComparisonTables(markdown.slice(at, end));
  return `${markdown.slice(0, at)}\n${table}\n${body}${markdown.slice(end)}`;
}

/** Drops a model-written desktop-vs-mobile table: code's measured one replaces it. */
function stripComparisonTables(section: string): string {
  const lines = section.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const header = lines[i];
    if (/^\s*\|/.test(header) && /desktop/i.test(header) && /mobile|phone/i.test(header)) {
      while (i + 1 < lines.length && /^\s*\|/.test(lines[i + 1])) i++;
      if (i + 1 < lines.length && lines[i + 1].trim() === '' && out.at(-1)?.trim() === '') i++;
      continue;
    }
    out.push(header);
  }
  return out.join('\n');
}

/** Puts the measured accessibility bullets at the top of the Accessibility section. */
export function insertAccessibilityFacts(markdown: string, facts: AuthorFacts | null): string {
  if (!facts) return markdown;
  const m = /^## Accessibility[^\n]*\n/m.exec(markdown);
  if (!m) return markdown;
  const lines = accessibilityLines(facts);
  if (lines.length === 0) return markdown;
  const at = m.index + m[0].length;
  return `${markdown.slice(0, at)}\n${lines.map((l) => `- ${l}`).join('\n')}\n${markdown.slice(at)}`;
}
