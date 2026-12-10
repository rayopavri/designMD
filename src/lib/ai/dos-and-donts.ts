// Matches every heading spelling the author model is known to emit for the
// Do's and Don'ts section: "Do's and Don'ts", "Dos and Donts", "Do's & Don'ts"
// (straight or curly apostrophes), with optional closing hashes.
const DOS_AND_DONTS_HEADING = /^##\s+Do['’]?s\s+(?:and|&)\s+Don['’]?ts\s*#*\s*$/im;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const FENCE = /^\s*(```|~~~)/;

/**
 * Returns the Do's and Don'ts section (heading included) and its offset, or
 * null when the heading is absent. The section ends at the next `## ` heading
 * outside a code fence, or the end of the document.
 */
export function findDosAndDontsSection(markdown: string): { section: string; start: number } | null {
  const heading = DOS_AND_DONTS_HEADING.exec(markdown);
  if (!heading) return null;
  const start = heading.index;
  let offset = start + heading[0].length;
  let inFence = false;
  for (const line of markdown.slice(offset).split('\n').slice(1)) {
    offset += 1; // the newline before this line
    if (FENCE.test(line)) inFence = !inFence;
    else if (!inFence && /^##\s+/.test(line)) {
      return { section: markdown.slice(start, offset - 1), start };
    }
    offset += line.length;
  }
  return { section: markdown.slice(start), start };
}

export interface DosAndDontsTable {
  section: string;
  /** Number of guidance rows (header and separator excluded). */
  bodyRows: number;
  /** Absolute offset right after the last row of the table. */
  insertOffset: number;
}

/**
 * Finds the first markdown table (header + separator) in the Do's and Don'ts
 * section that sits outside a code fence. Outer pipes are optional.
 */
export function findDosAndDontsTable(markdown: string): DosAndDontsTable | null {
  const found = findDosAndDontsSection(markdown);
  if (!found) return null;
  const { section, start } = found;
  const lines = section.split('\n');
  let lineStart = 0;
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (FENCE.test(line)) inFence = !inFence;
    const next = lines[i + 1];
    if (!inFence && line.includes('|') && next !== undefined && TABLE_SEPARATOR.test(next)) {
      let end = i + 1;
      let endOffset = lineStart + line.length + 1 + next.length;
      while (end + 1 < lines.length && lines[end + 1].includes('|') && lines[end + 1].trim() !== '') {
        end += 1;
        endOffset += 1 + lines[end].length;
      }
      // Insert before a trailing \r so CRLF rows stay intact.
      const lastLine = lines[end];
      const insertAt = lastLine.endsWith('\r') ? endOffset - 1 : endOffset;
      return { section, bodyRows: end - (i + 1), insertOffset: start + insertAt };
    }
    lineStart += line.length + 1;
  }
  return null;
}
