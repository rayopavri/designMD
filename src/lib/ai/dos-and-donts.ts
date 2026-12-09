// Matches every heading spelling the author model is known to emit for the
// Do's and Don'ts section: "Do's and Don'ts", "Dos and Donts", "Do's & Don'ts"
// (straight or curly apostrophes).
const DOS_AND_DONTS_HEADING = /^##\s+Do['’]?s\s+(?:and|&)\s+Don['’]?ts[^\n]*$/im;

/**
 * Returns the Do's and Don'ts section (heading included) and its offset, or
 * null when the heading is absent. The section ends at the next `## ` heading
 * or the end of the document.
 */
export function findDosAndDontsSection(markdown: string): { section: string; start: number } | null {
  const heading = DOS_AND_DONTS_HEADING.exec(markdown);
  if (!heading) return null;
  const start = heading.index;
  const afterHeading = start + heading[0].length;
  const next = markdown.slice(afterHeading).search(/\n##\s+/);
  const end = next === -1 ? markdown.length : afterHeading + next;
  return { section: markdown.slice(start, end), start };
}
