/**
 * Rewrites only the DESIGN.md sections Jev failed, using the failed checks as
 * a concrete fix list. The YAML and the passing sections are left untouched.
 */
import { findDosAndDontsTable } from '@/lib/ai/dos-and-donts';
import { parseDesignMd, replaceSection, SECTION_HEADINGS, type SectionKey } from './design-md-parts';
import { fixesFor, type QualityReport } from './evaluate-design-md';

/**
 * A section with a failed check is always rewritten. A section below this
 * (0–1) is also rewritten for its unsure checks and, if its guidance is
 * vague, for specificity.
 */
export const SECTION_TARGET = 0.8;
/** Specificity level (0–3) below which a weak section is told to be concrete. */
const SPECIFIC_ENOUGH = 2;
export const SPECIFICITY_FIX =
  "Make the guidance concrete: tie each rule to this brand's named tokens and say when to use and when not to use them.";
const MAX_SECTIONS_PER_ROUND = 4;

export const REPAIR_SYSTEM_PROMPT = `You revise sections of a DESIGN.md file. The reader is an AI coding agent that
uses it to build on-brand UI, so every rule must be concrete and tied to the
token names in the YAML front matter.

You get the YAML tokens, facts about the brand, and some sections, each with a
list of problems a reviewer found. Rewrite each listed section so every problem
is fixed, keeping everything in it that was already correct.

RULES:
- Output ONLY the rewritten sections, each starting with its exact "## " heading
  line as given. No preamble, no YAML, no code fences around the output.
- Use only token names that exist in the YAML (e.g. \`{colors.primary}\`,
  \`{rounded.md}\`, \`typography.body-md\`). Never invent tokens or hex values.
- Use only facts from the brand facts or the existing text. If a fact (such as
  the audience) is unknown, describe what the page shows instead of guessing.
- Keep "(inferred)" labels where they are.
- In the Do's and Don'ts table keep the two-column markdown table, keep every row
  that starts with "⚠️ WCAG" or "Reserve \`{colors." exactly as it is, and make
  every row name a specific element and a token.
- In Components, keep one "### " subsection per component, each covering its
  look, its states (hover, focus, disabled or status) and when to use it. A
  state that the YAML or brand facts don't show must be a conservative default
  marked "(inferred)", e.g. "Disabled (inferred): 50% opacity".
- Motion, Responsive, Accessibility and Brand Assets & Channels may only state
  values found in measuredOnPage (durations, easings, breakpoints, contrast,
  contrastFixes, brandAssets). In Accessibility, never recommend a failing
  colour pair: give the replacement from contrastFixes as a deviation.
- Plain designer language. No emojis. No words like stunning, beautiful, modern,
  seamless, sophisticated or world-class.`;

export interface RepairPlan {
  sections: Array<{ key: SectionKey; heading: string; text: string; fixes: string[] }>;
}

export function planRepair(md: string, report: QualityReport): RepairPlan {
  const parts = parseDesignMd(md);
  const candidates = report.sections
    .filter((s) => !s.missing)
    .map((s) => {
      const fixes = fixesFor(report, s.key);
      if (s.quality < SECTION_TARGET) {
        // Unsure answers alone don't trigger a rewrite, but once a section is
        // weak they are the best list of what to improve.
        for (const c of s.checks) if (c.verdict === 'unsure' && !fixes.includes(c.fix)) fixes.push(c.fix);
        if (s.specificity < SPECIFIC_ENOUGH) fixes.push(SPECIFICITY_FIX);
      }
      return { s, fixes };
    })
    .filter((x) => x.fixes.length > 0)
    .sort((a, b) => a.s.quality - b.s.quality)
    .slice(0, MAX_SECTIONS_PER_ROUND);
  return {
    sections: candidates.flatMap(({ s, fixes }) => {
      const sec = parts.sections.find((p) => p.key === s.key);
      return sec ? [{ key: s.key, heading: sec.heading, text: sec.text, fixes }] : [];
    }),
  };
}

export function buildRepairPrompt(md: string, plan: RepairPlan, brandFacts: Record<string, unknown>): string {
  const { frontMatter } = parseDesignMd(md);
  const blocks = plan.sections.map(
    (s) => `<section heading="## ${s.heading}">\n${s.text}\n</section>\n<problems>\n${s.fixes.map((f) => `- ${f}`).join('\n')}\n</problems>`,
  );
  return [
    '<yaml>',
    frontMatter,
    '</yaml>',
    '<brand_facts>',
    JSON.stringify(brandFacts, null, 2),
    '</brand_facts>',
    '',
    `Rewrite these ${plan.sections.length} section(s):`,
    '',
    ...blocks,
  ].join('\n');
}

/** Splits model output into "## " sections and maps them to section keys. */
export function parseRepairOutput(output: string): Map<SectionKey, string> {
  const text = output.replace(/^```[a-z]*\n?/i, '').replace(/\n?```\s*$/, '');
  const out = new Map<SectionKey, string>();
  const chunks = text.split(/^(?=##\s+(?!#))/m).filter((c) => /^##\s+/.test(c));
  for (const chunk of chunks) {
    const heading = /^##\s+(.+)$/m.exec(chunk)?.[1]?.trim() ?? '';
    const key = SECTION_HEADINGS.find(([, re]) => re.test(heading))?.[0];
    if (key && !out.has(key)) out.set(key, chunk.trim());
  }
  return out;
}

/** Applies rewritten sections (only those that were planned) to the document. */
export function applyRepair(md: string, plan: RepairPlan, rewritten: Map<SectionKey, string>): string {
  let doc = md;
  // Rows the pipeline adds in code must survive a Do's and Don'ts rewrite.
  const protectedRows = parseDesignMd(md)
    .dosDontsRows.filter((r) => r.generated)
    .map((r) => `| ${r.doText} | ${r.dontText} |`);

  for (const { key } of plan.sections) {
    const next = rewritten.get(key);
    if (!next || next.split('\n').length < 2) continue;
    const section = parseDesignMd(doc).sections.find((s) => s.key === key);
    if (!section) continue;
    // Keep the original heading spelling so other parsers still find it.
    const body = next.replace(/^##\s+.+$/m, `## ${section.heading}`);
    doc = replaceSection(doc, section, body);
  }

  if (plan.sections.some((s) => s.key === 'dosDonts') && protectedRows.length > 0) {
    const present = parseDesignMd(doc).dosDontsRows.map((r) => r.doText);
    const missing = protectedRows.filter((row) => !present.some((d) => row.startsWith(`| ${d} |`)));
    const table = findDosAndDontsTable(doc);
    if (table && missing.length > 0) {
      doc = doc.slice(0, table.insertOffset) + missing.map((r) => `\n${r}`).join('') + doc.slice(table.insertOffset);
    }
  }
  return doc;
}
