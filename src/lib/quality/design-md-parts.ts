/**
 * Splits a DESIGN.md into the pieces the quality checks look at: the YAML
 * tokens, each `## ` section, each `### ` component, and each row of the
 * Do's and Don'ts table. Pure; no I/O.
 */
import { load as yamlLoad } from 'js-yaml';

export type SectionKey =
  | 'overview'
  | 'colors'
  | 'typography'
  | 'layout'
  | 'elevation'
  | 'shapes'
  | 'components'
  | 'dosDonts'
  | 'contentStyle'
  | 'imagery'
  | 'motion'
  | 'responsive'
  | 'accessibility'
  | 'brandAssets';

/** Canonical order and the heading spellings each section is known by. */
export const SECTION_HEADINGS: Array<[SectionKey, RegExp]> = [
  ['overview', /^overview|^brand\s*&\s*style/i],
  ['colors', /^colou?rs?\b/i],
  ['typography', /^typography/i],
  ['layout', /^layout/i],
  ['elevation', /^elevation/i],
  ['shapes', /^shapes?/i],
  ['components', /^components?/i],
  ['dosDonts', /^do['’]?s\s+(and|&)\s+don['’]?ts/i],
  ['contentStyle', /^content\s+style/i],
  ['imagery', /^imagery/i],
  // Optional sections, written only when the browser measurement supports them.
  ['motion', /^motion\b/i],
  ['responsive', /^responsive|^breakpoints/i],
  ['accessibility', /^accessibility/i],
  ['brandAssets', /^brand\s+assets/i],
];

export interface DesignMdSection {
  key: SectionKey;
  heading: string;
  /** Section text, heading line included. */
  text: string;
  start: number;
  end: number;
}

export interface DosDontsRow {
  index: number;
  doText: string;
  dontText: string;
  /** Rows the pipeline adds in code (WCAG, reserved status colours). */
  generated: boolean;
}

export interface DesignMdParts {
  frontMatter: string;
  tokens: Record<string, unknown>;
  body: string;
  /** Offset of `body` within the original document. */
  bodyOffset: number;
  sections: DesignMdSection[];
  components: Array<{ name: string; text: string }>;
  dosDontsRows: DosDontsRow[];
}

const FENCE = /^\s*(```|~~~)/;

export function splitFrontMatter(md: string): { frontMatter: string; body: string; bodyOffset: number } {
  const m = /^(?:\s*#[^\n]*\n)*\s*---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(md);
  if (!m) return { frontMatter: '', body: md, bodyOffset: 0 };
  return { frontMatter: m[1], body: md.slice(m[0].length), bodyOffset: m[0].length };
}

export function parseDesignMd(md: string): DesignMdParts {
  const { frontMatter, body, bodyOffset } = splitFrontMatter(md);
  let tokens: Record<string, unknown> = {};
  try {
    const loaded = frontMatter ? yamlLoad(frontMatter) : null;
    if (loaded && typeof loaded === 'object') tokens = loaded as Record<string, unknown>;
  } catch {
    tokens = {};
  }

  // Find `## ` headings outside code fences.
  const heads: Array<{ heading: string; start: number }> = [];
  let offset = 0;
  let inFence = false;
  for (const line of body.split('\n')) {
    if (FENCE.test(line)) inFence = !inFence;
    else if (!inFence && /^##\s+/.test(line) && !/^###/.test(line)) {
      heads.push({ heading: line.replace(/^##\s+/, '').replace(/\s*#*\s*$/, '').trim(), start: offset });
    }
    offset += line.length + 1;
  }

  const sections: DesignMdSection[] = [];
  heads.forEach((h, i) => {
    const end = i + 1 < heads.length ? heads[i + 1].start : body.length;
    const key = SECTION_HEADINGS.find(([, re]) => re.test(h.heading))?.[0];
    if (!key || sections.some((s) => s.key === key)) return;
    sections.push({
      key,
      heading: h.heading,
      text: body.slice(h.start, end).trimEnd(),
      start: bodyOffset + h.start,
      end: bodyOffset + end,
    });
  });

  const componentsText = sections.find((s) => s.key === 'components')?.text ?? '';
  const components = componentsText
    .split(/^###\s+/m)
    .slice(1)
    .map((chunk) => {
      const [first, ...rest] = chunk.split('\n');
      return { name: first.trim(), text: `### ${first.trim()}\n${rest.join('\n')}`.trim() };
    })
    .filter((c) => c.name.length > 0);

  const dosText = sections.find((s) => s.key === 'dosDonts')?.text ?? '';
  const dosDontsRows = parseTableRows(dosText);

  return { frontMatter, tokens, body, bodyOffset, sections, components, dosDontsRows };
}

function splitCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim());
}

function parseTableRows(section: string): DosDontsRow[] {
  const lines = section.split('\n');
  const sep = lines.findIndex((l) => /^\s*\|?\s*:?-{3,}/.test(l));
  if (sep < 1) return [];
  const rows: DosDontsRow[] = [];
  for (let i = sep + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.includes('|') || line.trim() === '') break;
    const [doText = '', dontText = ''] = splitCells(line);
    rows.push({
      index: rows.length,
      doText,
      dontText,
      generated: /^⚠️\s*WCAG/.test(doText) || /^Reserve `\{colors\./.test(doText),
    });
  }
  return rows;
}

/** Named token entries from a top-level YAML map (colors, typography, …). */
export function tokenEntries(tokens: Record<string, unknown>, key: string): Array<[string, unknown]> {
  const v = tokens[key];
  if (!v || typeof v !== 'object' || Array.isArray(v)) return [];
  return Object.entries(v as Record<string, unknown>);
}

/** Replaces one section's text (heading included) and returns the new document. */
export function replaceSection(md: string, section: DesignMdSection, newText: string): string {
  const trailing = md.slice(section.start, section.end).match(/\s*$/)?.[0] ?? '\n\n';
  return md.slice(0, section.start) + newText.trimEnd() + (trailing || '\n\n') + md.slice(section.end);
}
