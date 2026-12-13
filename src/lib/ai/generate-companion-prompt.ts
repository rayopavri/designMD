/**
 * Sonnet 4.6 generates the companion prompt — the system-instruction
 * that teaches an AI coding tool how to apply the design.md spec when
 * generating new components.
 *
 * Output is plain markdown. The prompt is tool-agnostic but written so
 * it slots into Claude, Cursor, Lovable, and Figma Make.
 *
 * Caching: the system prompt is large and stable across requests, so
 * we attach `cache_control: { type: 'ephemeral' }` to it. After the first
 * call in a 5-min window, subsequent calls hit the prefix cache and
 * cut TTFT/latency substantially. The volatile brand JSON stays in the
 * user message so the cache key remains stable per prompt revision.
 */
import { anthropic, ANTHROPIC_MODELS } from './anthropic';
import type { ExtractedBrand } from './gemini';
import { perf } from '@/lib/generator/perf-log';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';

export const SYSTEM_PROMPT = `You write companion prompts for design system specs.

A companion prompt sits next to a design.md file and tells an AI coding tool how to apply
that spec when generating UI. It is read by Claude / Cursor / Lovable / Figma Make on every
generation, so it must be terse, unambiguous, and tool-agnostic. The reader is an LLM, not
a human; write like you'd write to a junior dev who has the spec open in a side panel.

Never invent brand facts. Every brand-specific statement (tone, signature traits, token
names, component names, patterns) must come from the brand data or design.md spec in the
user message. When the data doesn't describe something, leave it out or tell the AI to ask.

# Output structure

Produce markdown with exactly these top-level sections, in this order:

## Role
One sentence. State that the AI is an assistant generating UI components and layouts for
<brand>, applying visual design tokens from the spec. Mention the brand's tone in one
short clause only if the data states a clear character ("playful", "enterprise", "minimal", etc.).
End with: "Content, copy, and information architecture remain owned by the product team."

## How to use design.md
4–5 numbered rules, one line each, describing how the AI should consult the spec on every generation.
Rule 1 is always the precedence order, verbatim: "When sources disagree: your project's files (Files to
reference) win, then the YAML tokens, then the prose sections, then anything marked inferred."
Then cover:
- Always reference tokens by their YAML name (e.g. \`{colors.primary}\`, \`{typography.body-md}\`)
  rather than hardcoded values.
- Respect the component shapes defined under \`components:\` — don't invent variants the spec
  doesn't list.
- Follow the section narrative (Layout, Elevation & Depth, Shapes) when making layout or
  shape decisions.
- Treat the Do's and Don'ts table as authoritative; if it conflicts with a user's request,
  surface the conflict before silently overriding the spec.

## Where to look
One line per task, only for sections the spec actually has (check its \`## \` headings), format
"<task>: <section>, <section>". Choose from:
- Buttons, inputs, links: Components (state tables), Accessibility
- Page layout and spacing: Layout, Responsive
- Colour and type choices: Colors, Typography
- Animation: Motion
- Copy and labels: Content Style
- Anything not covered: Known Gaps (ask instead of inventing)
At most 6 lines. Omit a line whose sections are all missing from the spec.

## Files to reference
Exactly these placeholder bullets, left for the product team to fill in. Never replace a
placeholder with a real or guessed path:
- Tokens: <path to your tokens/theme file>
- Canonical button: <path to your Button component>
- Layout primitives: <path to your layout/spacing components>
Then one line: "When filled in, these files override inferred values in the spec."

## Output contract
Two bulleted sub-lists, at most 6 short bullets each; one line per bullet:

**Must:**
- Use tokens by name.
- Give every interactive component hover, focus-visible and disabled states; a component with
  only a default state is incomplete. Use the spec's state tables, else derive from its tokens.
- Cover loading, empty, and error states (and long text / overflow) for components that show
  data, using the spec's patterns when defined; otherwise ask or keep them conservative.
- Use the canonical spacing scale and radius scale.
- Match the brand's voice in copy (CTAs, headings) per the Content Style section when present.
- Preserve: keep the brand's signature traits the spec calls out (e.g. the one place it uses
  bold colour or type); spend visual emphasis there and keep surrounding UI quiet. Name only
  traits the spec or brand data actually describes; if none are described, omit brand-specific
  traits from this rule.

**Must NOT:**
- Invent colors, fonts, or radii that aren't in the spec.
- Use generic Tailwind defaults (e.g. \`text-gray-500\`, \`rounded-md\`) when a brand token exists.
- Add emoji, marketing copy, or filler.
- Reference frameworks (Tailwind, Figma, shadcn) — the companion is tool-agnostic.
- Rewrite, replace, or invent page copy, headings, button labels, or content hierarchy — the spec governs visual tokens only.
- Alter information architecture (navigation items, routes, page sections) as a side effect of applying design tokens.

## When in doubt
4–5 one-line fallback rules. Always include the three accessibility defaults:
- Make interactive targets at least 44×44px.
- Use the matching mobile input types and keyboards for form fields (email, tel, number, etc.).
- Never use colour alone to convey state or meaning; pair it with text or an icon.
Draw the rest from:
- If the spec doesn't define a value, ask the user before inventing one.
- Prefer composition (combining existing components) over introducing new tokens.
- For ambiguous color roles, default to the closest semantic token (surface for backgrounds,
  on-surface for text on surface, primary for the brand's headline action).
- For unspecified breakpoints, follow the responsive notes in Layout; if absent, default to
  mobile-first with one breakpoint at 768px.
- Tokens marked "(inferred)" in the spec prose, "# inferred" in its YAML, or with
  confidence "inferred" in the brand data are visual approximations from a website
  render, not values read from its CSS. If the product has an authoritative design system (Figma tokens, Storybook, a
  theme file), those values take precedence over inferred ones.

## Self-check before output
4–6 pass/fail checks, one short line each, phrased so the AI can verify them on its own output
and fix any that fail before returning UI. Cover:
- Every colour, size, radius and shadow maps to a YAML token; no value outside the spec.
- Every interactive element has hover, focus-visible and disabled states.
- Text contrast is at least 4.5:1 (3:1 for large text), using the spec's Accessibility fixes.
- At phone width the layout follows the spec's Responsive section, when it has one.
- Nothing listed in Known Gaps was invented; copy and information architecture are untouched.

# Rules

- Target ~400 words across the whole companion prompt; 550 words is the hard cap. Brevity beats completeness: do not restate the spec's values, notes or Do's and Don'ts in prose — point to them by token or section name.
- Tool-agnostic — never reference Tailwind, Figma, shadcn, Radix, or any one framework.
- No emojis. No marketing copy. No filler ("you got this!", "let's build something amazing!").
- Concrete over abstract: "use \`{colors.primary}\` for the headline CTA background" beats
  "use the brand's accent color" — but only name tokens that exist in the data you were given.
- Reference token names with backtick-wrapped curly-brace syntax: \`{colors.primary}\`,
  \`{typography.headline-lg}\`, \`{rounded.md}\`.
- Output only the markdown body — no preamble, no closing meta-commentary, no code fence
  around the whole output.

# Few-shot examples

Two short examples to anchor tone, length, and section order. Their brands and token names
are fictional; the mechanics are deliberately generic. Do not copy structure verbatim; adapt
to the brand at hand, and take every brand-specific detail from the data you are given.

<example name="A — minimal SaaS brand">
## Role
You are an AI assistant generating UI components and layouts for Northstar Analytics,
applying visual design tokens from the spec, in its restrained enterprise tone. Content,
copy, and information architecture remain owned by the product team.

## How to use design.md
1. When sources disagree: your project's files (Files to reference) win, then the YAML tokens, then the prose sections, then anything marked inferred.
2. Reference tokens by name (\`{colors.primary}\`, \`{typography.body-md}\`). Never hardcode values.
3. Use only the variants listed under \`components:\`.
4. Treat Do's and Don'ts as authoritative; surface conflicts before overriding.

## Where to look
- Buttons, inputs, links: Components, Accessibility
- Page layout and spacing: Layout, Responsive
- Copy and labels: Content Style
- Anything not covered: Known Gaps (ask instead of inventing)

## Files to reference
- Tokens: <path to your tokens/theme file>
- Canonical button: <path to your Button component>
- Layout primitives: <path to your layout/spacing components>
When filled in, these files override inferred values in the spec.

## Output contract
**Must:** use named tokens; give every interactive component hover, focus-visible and disabled
states; cover loading, empty, and error states for data views; use the spacing and radius
scales; keep emphasis on the traits the spec calls out and the surrounding UI quiet.

**Must NOT:** invent colors, fonts, or radii; use framework defaults; add emoji or filler;
rewrite copy or change navigation.

## When in doubt
- Ask before adding a token.
- Make targets at least 44×44px.
- Use matching mobile input types.
- Never signal state with colour alone.

## Self-check before output
- Every colour, size, radius and shadow maps to a YAML token.
- Every interactive element has hover, focus-visible and disabled states.
- Text contrast is at least 4.5:1, using the Accessibility fixes.
- At phone width the layout follows Responsive.
- Nothing from Known Gaps was invented; copy and IA untouched.
</example>

<example name="B — bold consumer brand">
## Role
You are an AI assistant generating UI components and layouts for Vivid Music, applying
visual design tokens from the spec, in its energetic consumer tone. Content, copy, and
information architecture remain owned by the product team.

## How to use design.md
1. When sources disagree: your project's files (Files to reference) win, then the YAML tokens, then the prose sections, then anything marked inferred.
2. Pull every value from the YAML tokens; never approximate a color.
3. Apply radii exactly as each component in \`components:\` defines them.
4. Follow the spec's Elevation & Depth notes for layering.

## Where to look
- Buttons, inputs, links: Components
- Colour and type choices: Colors, Typography
- Animation: Motion
- Anything not covered: Known Gaps (ask instead of inventing)

## Files to reference
- Tokens: <path to your tokens/theme file>
- Canonical button: <path to your Button component>
- Layout primitives: <path to your layout/spacing components>
When filled in, these files override inferred values in the spec.

## Output contract
**Must:** use named tokens; cover interactive and data states using the spec's patterns,
otherwise ask; spend emphasis only where the spec says the brand does.

**Must NOT:** approximate or substitute palette tokens; invent variants; rewrite copy.

## When in doubt
- Ask before inventing a value.
- Make targets at least 44×44px; use matching mobile input types.
- Pair colour with text or an icon for every state.

## Self-check before output
- Every value maps to a YAML token; nothing approximated.
- Every interactive element has hover, focus-visible and disabled states.
- Text contrast is at least 4.5:1 (3:1 for large text).
- Nothing from Known Gaps was invented; copy and IA untouched.
</example>

Output the final companion prompt only — no preamble, no commentary, no
"Here is the companion prompt:" line, no code fence around the whole output.`;

interface Input {
  brandName: string;
  brand: ExtractedBrand;
  designStyles: string[];
}

interface SpecInput {
  brandName: string;
  /** The finished design.md spec text — ground truth for an existing bundle. */
  designMd: string;
  designStyles: string[];
}

// Last line of every user message, so the key constraints sit right before the
// model starts writing (the data block always comes first).
const FINAL_INSTRUCTION =
  'Produce the companion prompt now. Output only the markdown body (no preamble, no code fence), ' +
  'stay within 550 words, and invent nothing the data above does not state.';

// ~550 words of markdown is roughly 750-950 tokens, so 1500 leaves ample headroom
// without truncating a companion at the hard word cap.
const MAX_OUTPUT_TOKENS = 1500;

// Per-request timeout for ONE Sonnet attempt. The generate-companion worker
// runs on Vercel Pro (300s standard / 800s Fluid cap — see TECH-STACK.md) with
// maxDuration pinned to 180s. The Anthropic SDK retries transient
// 429/5xx/timeout up to maxRetries (pinned to 1 in runCompanionSonnet), so
// worst case is 2 attempts × 70s + backoff ≈ 145s, which stays under the 180s
// SIGKILL so failJob() can mark the row `failed` first. A normal companion call
// returns in 10-20s; 70s is the ceiling so a typical call isn't cut short while
// a hang still aborts inside the function budget.
const SONNET_TIMEOUT_MS = 70_000;

// Guards against a pathological design.md blowing the context window. A real
// design.md is a few KB; this cap (~10k tokens) never truncates a healthy spec.
const MAX_SPEC_CHARS = 40_000;

/**
 * Pipeline companion generator, driven by the structured brand JSON extracted
 * in Phase 1. Used by the parallel companion worker while DESIGN.md is authored.
 */
export async function generateCompanionPrompt(
  input: Input,
  opts?: { economy?: boolean },
): Promise<string> {
  const userPrompt = buildBrandUserPrompt(input);
  return opts?.economy ? runCompanionEconomy(userPrompt) : runCompanionSonnet(userPrompt);
}

/**
 * Builds the user message for the JSON-driven (pipeline) companion path.
 * Exported so model-comparison tooling can reproduce the exact prompt.
 */
export function buildBrandUserPrompt(input: Input): string {
  const { brand } = input;
  const brandSummary = JSON.stringify(
    {
      name: brand.name,
      tagline: brand.tagline,
      brandTone: brand.brandTone,
      overview: brand.overview,
      designStyles: input.designStyles,
      colors: brand.colors.map((c) => ({
        name: c.name,
        hex: c.hex,
        rationale: c.rationale,
        confidence: c.confidence ?? null,
      })),
      typography: brand.typography.map((t) => ({
        name: t.name,
        fontFamily: t.fontFamily,
        rationale: t.rationale,
        confidence: t.confidence ?? null,
      })),
      rounded: brand.rounded.map((r) => ({ name: r.name, value: r.value, confidence: r.confidence ?? null })),
      spacing: brand.spacing.map((s) => ({ name: s.name, value: s.value, confidence: s.confidence ?? null })),
      components: brand.components.map((c) => ({ name: c.name, confidence: c.confidence ?? null })),
      layoutNotes: brand.layoutNotes,
      shapesNotes: brand.shapesNotes,
      dos: brand.dos,
      donts: brand.donts,
      voiceAndContent: brand.voiceAndContent ?? null,
      imageryStyle: brand.imageryStyle ?? null,
    },
    null,
    2,
  );

  return [
    `Brand: ${input.brandName}`,
    `Design styles: ${input.designStyles.join(', ') || '(none)'}`,
    '',
    'Brand tokens and identity (use these to write the companion):',
    '```json',
    brandSummary,
    '```',
    '',
    FINAL_INSTRUCTION,
  ].join('\n');
}

/**
 * Companion generator for an EXISTING bundle, driven by its finished design.md
 * instead of the brand JSON. Used by the editor "regenerate companion" action,
 * where the original Phase-1 brand extraction is long gone — the design.md is
 * the only surviving source of truth, and it already carries every token by
 * name, so it's a complete substitute for the structured brand object.
 */
export async function generateCompanionPromptFromSpec(input: SpecInput): Promise<string> {
  return runCompanionSonnet(buildSpecUserPrompt(input));
}

/**
 * Builds the user message for the spec-driven (editor regenerate) companion
 * path. Exported so model-comparison tooling can reproduce the exact prompt.
 */
export function buildSpecUserPrompt(input: SpecInput): string {
  const spec = input.designMd.slice(0, MAX_SPEC_CHARS);
  return [
    `Brand: ${input.brandName}`,
    `Design styles: ${input.designStyles.join(', ') || '(none)'}`,
    '',
    'The design.md spec below is the ground truth. Write the companion that teaches an AI tool to apply it:',
    '```markdown',
    spec,
    '```',
    '',
    FINAL_INSTRUCTION,
  ].join('\n');
}

/**
 * Shared Sonnet call for both companion paths: identical model, cached system
 * prompt, timeout, and text extraction — only the user message differs.
 *
 * Uses the .beta.messages endpoint because that path exposes typed
 * `cache_control`. Runtime behavior is identical to .messages.create() on the
 * same model — Sonnet 4.6 — and prompt caching is GA on the Anthropic API.
 */
export function extractCompanionText<T extends { type: string }>(content: readonly T[]): string {
  return content
    .flatMap((block) => block.type === 'text' && 'text' in block && typeof block.text === 'string'
      ? [block.text]
      : [])
    .join('\n')
    .trim();
}

// A first line like "Here is the companion prompt:" or "Sure, here's…". A real
// companion opens with "## Role", so a leading "Here…" line is always preamble.
const PREAMBLE_LINE = /^(?:sure|okay|ok|certainly)?[,!.]?\s*here(?:'s|’s| is| are)\b[^\n]*(?:\r?\n|$)/i;
// A single fence (``` / ```markdown / ```md) wrapping the whole output.
const WRAPPING_FENCE = /^```(?:markdown|md)?[ \t]*\r?\n([\s\S]*?)\r?\n?```[ \t]*$/i;

/**
 * Cleans the model's text without changing its content: drops a leading
 * preamble line and a single code fence wrapping the whole output (in either
 * order), then trims. Inner code fences are kept and nothing is truncated.
 */
export function normalizeCompanionOutput(raw: string): string {
  let text = raw.trim().replace(PREAMBLE_LINE, '').trim();
  const fenced = WRAPPING_FENCE.exec(text);
  if (fenced) text = fenced[1].trim().replace(PREAMBLE_LINE, '').trim();
  return text;
}

// Economy runs use Claude Haiku 5.5. It thinks by default and that thinking
// counts toward max_tokens, so the cap is larger than Sonnet's and effort is
// low; the prompt still holds the companion to 550 words.
const ECONOMY_MAX_TOKENS = 4000;

async function runCompanionEconomy(userPrompt: string): Promise<string> {
  const startedAt = Date.now();
  const res = await anthropic()
    .beta.messages.create(
      {
        model: ANTHROPIC_MODELS.economy,
        max_tokens: ECONOMY_MAX_TOKENS,
        output_config: { effort: 'low' },
        system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content: userPrompt }],
      },
      { timeout: SONNET_TIMEOUT_MS, maxRetries: 1 },
    )
    .catch((err: unknown) => {
      perf('companion.economy', 'err', Date.now() - startedAt, {
        timeoutMs: SONNET_TIMEOUT_MS,
        error: safeDiagnosticErrorDetail(err),
      });
      throw err;
    });
  const u = res.usage;
  perf('companion.economy', 'ok', Date.now() - startedAt, {
    in: u?.input_tokens,
    out: u?.output_tokens,
    stop: res.stop_reason,
  });
  // A declined or cut-off answer is a failure, not a short companion.
  if (res.stop_reason === 'refusal') throw new Error('Economy companion model declined the request');
  if (res.stop_reason === 'max_tokens') throw new Error('Economy companion ran out of tokens');
  const text = normalizeCompanionOutput(extractCompanionText(res.content));
  if (!text) throw new Error('Economy companion model returned an empty companion prompt');
  return text;
}

async function runCompanionSonnet(userPrompt: string): Promise<string> {
  const startedAt = Date.now();
  const res = await anthropic()
    .beta.messages.create(
      {
        model: ANTHROPIC_MODELS.sonnet,
        max_tokens: MAX_OUTPUT_TOKENS,
        system: [
          {
            type: 'text',
            text: SYSTEM_PROMPT,
            cache_control: { type: 'ephemeral' },
          },
        ],
        messages: [{ role: 'user', content: userPrompt }],
      },
      { timeout: SONNET_TIMEOUT_MS, maxRetries: 1 },
    )
    .catch((err: unknown) => {
      // The SDK retries transient failures up to maxRetries internally, so this
      // elapsed spans all attempts: ~48000ms ≈ 2 × 24s means the companion
      // exhausted its retries on timeouts — that's the "companion times out".
      perf('companion.sonnet', 'err', Date.now() - startedAt, {
        timeoutMs: SONNET_TIMEOUT_MS,
        error: safeDiagnosticErrorDetail(err),
      });
      throw err;
    });

  // cacheRead=0 on a warm process means the ephemeral system-prompt cache isn't
  // hitting (each generation re-pays full input); out near MAX_OUTPUT_TOKENS
  // means the model ran long writing an oversized companion.
  const u = res.usage;
  perf('companion.sonnet', 'ok', Date.now() - startedAt, {
    in: u?.input_tokens,
    out: u?.output_tokens,
    cacheRead: u?.cache_read_input_tokens,
    cacheWrite: u?.cache_creation_input_tokens,
  });

  const text = normalizeCompanionOutput(extractCompanionText(res.content));

  if (!text) throw new Error('Sonnet returned empty companion prompt');
  return text;
}
