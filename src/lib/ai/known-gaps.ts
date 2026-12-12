/**
 * The `## Known Gaps` section: what the measurement could not see, written in
 * code so the model can neither pad it nor drop it. It tells the coding agent
 * where the file is silent, so it asks or stays conservative there instead of
 * inventing values.
 */
import type { AuthorFacts } from '@/lib/generator/measure-analysis';

/** Interactive states every button and input needs; links need hover and focus. */
const NEEDED: Record<string, string[]> = {
  button: ['hover', 'focus', 'disabled'],
  input: ['focus', 'disabled'],
  link: ['hover', 'focus'],
};
const LABEL: Record<string, string> = { button: 'Buttons', input: 'Inputs', link: 'Links' };
const FREE_SOURCES = new Set(['Google Fonts', 'Bunny Fonts']);

export function knownGapsLines(facts: AuthorFacts | null): string[] {
  if (!facts) {
    return [
      'This file was written without a browser measurement of the page: every value is read from the page source or inferred from a screenshot. Check colours, sizes and states against the live site before relying on them.',
    ];
  }
  const lines: string[] = [];

  const viewports = facts.mobile ? `1440px and ${facts.mobile.viewport}px wide` : '1440px wide';
  lines.push(
    `Measured on one page (the URL given) at ${viewports}. Other pages were read for copy only, so components that appear only there (pricing tables, docs, dashboards, forms) are not described.`,
  );
  if (!facts.mobile) {
    lines.push('Mobile layout was not measured: responsive guidance comes from the CSS breakpoints alone.');
  }

  const cov = facts.coverage;
  if (cov && cov.blockedSheets > 0 && cov.sheets > 0) {
    const share = cov.blockedSheets / cov.sheets;
    lines.push(
      `${cov.blockedSheets} of ${cov.sheets} stylesheets could not be read (cross-origin), so hover/focus states, breakpoints and theme rules from them are missing${share >= 0.5 ? ' and absences below may be wrong' : ''}.`,
    );
  }

  for (const a of facts.absent) lines.push(`Not found: ${a}`);

  const states = facts.states ?? [];
  if (states.some((s) => s.component)) {
    for (const [comp, needed] of Object.entries(NEEDED)) {
      const seen = new Set(
        states.filter((s) => s.component === comp).map((s) => (s.state === 'focus-visible' ? 'focus' : s.state)),
      );
      if (seen.size === 0 && comp !== 'button') continue;
      const missing = needed.filter((st) => !seen.has(st));
      if (missing.length > 0) {
        lines.push(`${LABEL[comp]}: no measured ${missing.join(', ')} state. Derive it from the tokens and say so; do not invent a new colour for it.`);
      }
    }
  } else if (states.length === 0) {
    lines.push('No component hover, focus or disabled states were measured.');
  }

  lines.push('Error, empty, loading and success states and form validation were not visible on the measured page.');

  for (const f of facts.fonts ?? []) {
    if (f.source && FREE_SOURCES.has(f.source)) continue;
    lines.push(
      f.source && f.source !== 'unknown'
        ? `Font licence: ${f.family} is served from ${f.source}; confirm you may use it, or use the free fallback named in Typography.`
        : `Font licence: unknown for ${f.family}; confirm you may use it, or use the free fallback named in Typography.`,
    );
  }

  lines.push('Where this file is silent, ask, or reuse the closest existing token. Do not add colours, sizes, radii or shadows that are not in the YAML.');
  return lines;
}

/** Appends `## Known Gaps` at the end of the body (after any existing one is removed). */
export function appendKnownGaps(markdown: string, facts: AuthorFacts | null): string {
  const lines = knownGapsLines(facts);
  const body = markdown.replace(/\n## Known Gaps[\s\S]*?(?=\n## |$)/, '').trimEnd();
  return `${body}\n\n## Known Gaps\n\n${lines.map((l) => `- ${l}`).join('\n')}\n`;
}
