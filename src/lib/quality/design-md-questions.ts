/**
 * Every question Jev is asked about a DESIGN.md, in one place, so wording,
 * weights and fix instructions can be audited and tuned together.
 *
 * Rules of thumb (TypeSafe's guidance + our calibration):
 * - One observable judgment per question; a true answer means "good".
 * - The state holds only one section plus the tokens it talks about.
 * - Counting, regexes, hex maths and token existence stay in code.
 * - Each check carries the instruction Gemini gets when the check fails.
 */
import type { JevQuestion } from './jev-client';
import { colorName } from './color-names';
import { tokenEntries, type DesignMdParts, type SectionKey } from './design-md-parts';

export interface SectionCheck {
  /** Stable id, also the Jev question key. */
  id: string;
  question: JevQuestion;
  /** Instruction for the rewrite model when this check fails. */
  fix: string;
  weight?: number;
}

export interface SectionBattery {
  key: SectionKey;
  state: Record<string, unknown>;
  checks: SectionCheck[];
  /** State field the specificity Score reads. */
  specificityField: string;
}

const MAX_TOKEN_CHECKS = 10;
const MAX_COMPONENTS = 8;
const MAX_ROWS = 12;

const noul = (instructions: string, yes?: string, no?: string): JevQuestion =>
  yes && no ? { type: 'noul', instructions, criteria: { true: yes, false: no } } : { type: 'noul', instructions };

const safeId = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'x';

/** How concrete a section is: the one Score asked of every section. */
export const specificityQuestion = (field: string): JevQuestion => ({
  type: 'score',
  instructions: `How specific and actionable is the guidance in \`${field}\` for a developer building new screens for this brand?`,
  criteria: [
    'Generic statements that could describe almost any website',
    "Describes this brand's look but gives no rules a developer could follow",
    "Gives concrete rules tied to this brand's named tokens",
    "Gives concrete rules tied to named tokens, including when to use and when not to use them",
  ],
});
export const SPECIFICITY_LEVELS = 3;

/** Section weights for the overall score (components and rules matter most). */
export const SECTION_WEIGHTS: Record<SectionKey, number> = {
  overview: 1,
  colors: 1.5,
  typography: 1.2,
  layout: 1,
  elevation: 0.6,
  shapes: 0.6,
  components: 1.6,
  dosDonts: 1.6,
  contentStyle: 0.6,
  imagery: 0.5,
  motion: 0.4,
  responsive: 0.5,
  accessibility: 0.6,
  brandAssets: 0.3,
};

/** Placeholder lines the author writes when there was nothing to observe. */
export const PLACEHOLDER_SECTION = /^(no distinct voice patterns observed|no distinctive imagery observed)/im;

export function buildBatteries(parts: DesignMdParts): SectionBattery[] {
  const batteries: SectionBattery[] = [];
  for (const section of parts.sections) {
    const body = section.text;
    const checks: SectionCheck[] = [];
    const state: Record<string, unknown> = { section: body };

    switch (section.key) {
      case 'overview':
        checks.push(
          {
            id: 'names_audience',
            question: noul('Does `section` say who uses the product?', 'Names the kind of people or businesses that use the product', 'Describes only the brand or its look, without saying who uses it'),
            fix: 'Open with one sentence naming who uses the product, based only on the page content.',
          },
          {
            id: 'names_main_job',
            question: noul('Does `section` say what the interface must help its users do?'),
            fix: 'Add one sentence on the main job the interface does for its users.',
          },
          {
            id: 'describes_visual_feel',
            question: noul('Does `section` describe the visual style of the interface, such as its colours, density or mood?'),
            fix: 'Add two sentences describing the visual style (colour mood, density, contrast).',
          },
          {
            id: 'plain_language',
            question: noul(
              'Is `section` written in plain, factual language?',
              'Plain descriptive sentences',
              'Uses promotional words such as stunning, world-class, seamless or sophisticated',
            ),
            fix: 'Rewrite in plain, factual language; remove promotional adjectives.',
            weight: 0.5,
          },
        );
        break;

      case 'colors': {
        const colors = tokenEntries(parts.tokens, 'colors').slice(0, MAX_TOKEN_CHECKS);
        state.colors = Object.fromEntries(colors.map(([n, v]) => [n, typeof v === 'string' ? colorName(v) : 'unknown']));
        checks.push({
          id: 'explains_strategy',
          question: noul('Does `section` explain which colours carry actions and which colours form backgrounds and text?'),
          fix: 'Start with a short paragraph explaining which colours carry actions, which form surfaces, and which are for text.',
        });
        for (const [name] of colors) {
          checks.push({
            id: `role_${safeId(name)}`,
            question: noul(`Does \`section\` say what the "${name}" colour is used for in the interface?`),
            fix: `Give the "${name}" colour a bullet stating its concrete role (which elements use it).`,
            weight: 0.5,
          });
        }
        break;
      }

      case 'typography': {
        const levels = tokenEntries(parts.tokens, 'typography').slice(0, MAX_TOKEN_CHECKS);
        checks.push({
          id: 'explains_fonts',
          question: noul('Does `section` name the typefaces used and why they suit the brand?'),
          fix: 'Open by naming the typefaces and why they suit the brand.',
        });
        for (const [name] of levels) {
          checks.push({
            id: `level_${safeId(name)}`,
            question: noul(`Does \`section\` say which kind of text the "${name}" style is for?`),
            fix: `Give the "${name}" style a bullet saying exactly which text uses it (for example hero titles, card titles, captions).`,
            weight: 0.5,
          });
        }
        break;
      }

      case 'layout':
        checks.push(
          {
            id: 'spacing_unit',
            question: noul('Does `section` name the spacing tokens or pixel values to use between elements?'),
            fix: 'Say which spacing tokens to use between elements and inside components, by name.',
          },
          {
            id: 'grid',
            question: noul('Does `section` describe the grid, columns or content width?'),
            fix: 'Describe the grid or content width (columns, max width, gutters).',
          },
          {
            id: 'section_spacing',
            question: noul('Does `section` say how much space separates major page sections?'),
            fix: 'State the spacing token used between major page sections.',
          },
        );
        // With its own Responsive section, breakpoints live there instead.
        if (!parts.sections.some((s) => s.key === 'responsive')) {
          checks.push({
            id: 'responsive',
            question: noul('Does `section` describe how the layout changes on small screens?'),
            fix: 'Add how the layout adapts on mobile (stacking, navigation, spacing changes).',
          });
        }
        break;

      case 'elevation': {
        const levels = tokenEntries(parts.tokens, 'elevation').slice(0, 6);
        checks.push({
          id: 'shadow_weight',
          question: noul('Does `section` describe how strong or subtle the shadows are?'),
          fix: 'Open with one sentence on how strong the shadows are.',
        });
        for (const [name] of levels) {
          checks.push({
            id: `use_${safeId(name)}`,
            question: noul(`Does \`section\` say which elements use the "${name}" elevation level?`),
            fix: `State which elements use the "${name}" elevation level.`,
            weight: 0.5,
          });
        }
        break;
      }

      case 'shapes':
        checks.push(
          {
            id: 'radius_by_element',
            question: noul('Does `section` say which corner radius applies to which kind of element, such as buttons, cards or inputs?'),
            fix: 'Map each rounded token to the elements that use it (buttons, cards, inputs, pills).',
          },
          {
            id: 'radius_reason',
            question: noul('Does `section` explain the feel the corner radii give the interface?'),
            fix: 'Add one sentence on the feel the corner radii create.',
            weight: 0.5,
          },
        );
        break;

      case 'components':
        for (const c of parts.components.slice(0, MAX_COMPONENTS)) {
          const id = safeId(c.name);
          const ref = `\`components.${id}\``;
          state.components = { ...(state.components as object), [id]: c.text };
          checks.push(
            {
              id: `${id}_anatomy`,
              question: noul(`Does ${ref} describe what the component looks like, such as its colours, border or shape?`),
              fix: `In "${c.name}", describe its anatomy using token names (background, text, border, radius).`,
              weight: 0.7,
            },
            {
              id: `${id}_states`,
              question: noul(
                `Does ${ref} describe how the component changes in at least one interactive or status state, such as hover, focus, disabled, selected or error?`,
              ),
              fix: `In "${c.name}", describe its hover/focus/disabled (or status) states.`,
              weight: 0.7,
            },
            {
              id: `${id}_use_when`,
              question: noul(`Does ${ref} say when to use this component?`, 'Gives the situation the component is for', 'Only describes how it looks'),
              fix: `In "${c.name}", add a "use when" rule saying which situation it is for.`,
              weight: 0.7,
            },
          );
        }
        if (parts.components.length === 0) {
          checks.push({
            id: 'has_components',
            question: noul('Does `section` describe at least one specific UI component, such as a button or card?'),
            fix: 'Add a ### subsection for each main component in the YAML with anatomy, states and a use-when rule.',
            weight: 3,
          });
        }
        // Components are sent one by one, not as the whole section.
        if (parts.components.length > 0) delete state.section;
        break;

      case 'dosDonts': {
        const rows = parts.dosDontsRows.filter((r) => !r.generated).slice(0, MAX_ROWS);
        state.rows = Object.fromEntries(rows.map((r) => [`row_${r.index}`, { do: r.doText, dont: r.dontText }]));
        for (const r of rows) {
          const ref = `\`rows.row_${r.index}\``;
          checks.push(
            {
              id: `row_${r.index}_actionable`,
              question: noul(
                `Could a developer apply the rule in ${ref} to a new screen without asking what it means?`,
                'Names a specific element and the exact token or treatment to use',
                'Vague advice such as "keep it clean" or "be consistent"',
              ),
              fix: `Row ${r.index + 1} ("${r.doText.slice(0, 60)}"): make it name a specific element and token.`,
              weight: 0.6,
            },
          );
        }
        if (rows.length > 0) delete state.section;
        break;
      }

      case 'contentStyle':
        if (PLACEHOLDER_SECTION.test(body)) break;
        checks.push(
          {
            id: 'cta_style',
            question: noul('Does `section` describe how button labels are worded, such as verb form, casing or length?'),
            fix: 'Describe how CTA labels are worded (verb form, casing, length) with an example from the page.',
          },
          {
            id: 'heading_tone',
            question: noul('Does `section` describe how headlines are phrased?'),
            fix: 'Describe how headlines are phrased, with one example from the page.',
          },
        );
        break;

      case 'imagery':
        if (PLACEHOLDER_SECTION.test(body)) break;
        checks.push(
          {
            id: 'treatment',
            question: noul('Does `section` say what kind of imagery is used, such as photos, illustrations or product screenshots?'),
            fix: 'State the imagery treatment (photography, illustration, product UI…).',
          },
          {
            id: 'icons',
            question: noul('Does `section` describe the style of the icons?'),
            fix: 'Describe the icon style (outline/filled, stroke weight, corner style).',
            weight: 0.5,
          },
        );
        break;

      case 'motion':
        checks.push(
          {
            id: 'durations',
            question: noul('Does `section` give animation durations in milliseconds or as named duration tokens?'),
            fix: 'List the duration tokens (fast/base/slow) with their millisecond values.',
          },
          {
            id: 'easing',
            question: noul('Does `section` name the easing curve or curves to use?'),
            fix: 'Name the easing curves (cubic-bezier values and what they are used for).',
          },
          {
            id: 'reduced_motion',
            question: noul('Does `section` say what to do for users who prefer reduced motion?'),
            fix: 'Say how to handle prefers-reduced-motion (respected on the site, or a deviation to add it).',
            weight: 0.7,
          },
        );
        break;

      case 'responsive':
        checks.push(
          {
            id: 'breakpoints',
            question: noul('Does `section` give breakpoint widths in pixels?'),
            fix: 'List each breakpoint with its pixel width.',
          },
          {
            id: 'what_changes',
            question: noul('Does `section` say what changes in the layout at each breakpoint, such as columns, navigation or spacing?'),
            fix: 'For each breakpoint, say what changes (columns, navigation, spacing, type size).',
          },
        );
        break;

      case 'accessibility':
        checks.push(
          {
            id: 'contrast',
            question: noul('Does `section` state contrast results for text colours, with ratios or a pass/fail verdict?'),
            fix: 'State the measured contrast results for the main text colours, with ratios.',
          },
          {
            id: 'fix_not_copy',
            question: noul(
              'Does `section` tell the developer what to use instead wherever the brand fails an accessibility check?',
              'Gives a replacement colour, size or style for each failure, or says there are no failures',
              'Mentions a failure without saying what to do instead, or recommends copying it',
            ),
            fix: 'For each failing pair, write a deviation naming the passing replacement colour and its ratio.',
          },
          {
            id: 'focus',
            question: noul('Does `section` say how keyboard focus is shown?'),
            fix: 'Say how focus is shown (focus-visible ring token or outline), or add one as a deviation.',
            weight: 0.7,
          },
        );
        break;

      case 'brandAssets':
        checks.push(
          {
            id: 'names_assets',
            question: noul('Does `section` name concrete brand assets or channels, such as the theme colour, share image or social accounts?'),
            fix: 'Name the theme colour, share image and official channels that were found on the page.',
          },
        );
        break;
    }

    const specificityField = 'section' in state ? 'section' : 'components' in state ? 'components' : 'rows';
    if (checks.length > 0) batteries.push({ key: section.key, state, checks, specificityField });
  }
  return batteries;
}
