import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { findDosAndDontsSection, findDosAndDontsTable } from './dos-and-donts';

const TABLE = "| Do | Don't |\n| --- | --- |\n| a | b |\n| c | d |";

describe('findDosAndDontsSection', () => {
  it('stops at the next section', () => {
    const found = findDosAndDontsSection(`## Do's and Don'ts\n\n${TABLE}\n\n## Next\n\n| x | y |\n`);
    assert.ok(found);
    assert.doesNotMatch(found.section, /## Next/);
  });

  it('ignores a ## line inside a code fence', () => {
    const md = `## Do's and Don'ts\n\n\`\`\`md\n## Example\n\`\`\`\n\n${TABLE}\n\n## Next\n`;
    assert.match(findDosAndDontsSection(md)!.section, /\| c \| d \|/);
  });

  it('accepts heading spellings and closing hashes, but not other headings', () => {
    for (const h of ["## Do's and Don'ts", '## Dos and Donts', "## Do's & Don'ts", "## Do's and Don'ts ##"]) {
      assert.ok(findDosAndDontsSection(`${h}\n\n${TABLE}\n`), h);
    }
    assert.equal(findDosAndDontsSection("## Do's and Don'ts for contributors\n\n" + TABLE), null);
    assert.equal(findDosAndDontsSection('## Colors\n\ntext\n'), null);
  });
});

describe('findDosAndDontsTable', () => {
  it('counts guidance rows only and points after the last row', () => {
    const md = `## Do's and Don'ts\n\n${TABLE}\n\n## Next\n`;
    const table = findDosAndDontsTable(md)!;
    assert.equal(table.bodyRows, 2);
    assert.equal(md.slice(table.insertOffset, table.insertOffset + 1), '\n');
    assert.ok(md.slice(0, table.insertOffset).endsWith('| c | d |'));
  });

  it('reports zero rows for a header-only table', () => {
    assert.equal(findDosAndDontsTable("## Dos and Donts\n\n| Do | Don't |\n| --- | --- |\n")!.bodyRows, 0);
  });

  it('uses the real table, not a fenced example after it', () => {
    const md = `## Do's and Don'ts\n\n${TABLE}\n\n\`\`\`md\n| x | y |\n| --- | --- |\n| e | f |\n\`\`\`\n`;
    const table = findDosAndDontsTable(md)!;
    assert.ok(md.slice(0, table.insertOffset).endsWith('| c | d |'));
  });

  it('finds tables without outer pipes', () => {
    const md = "## Do's and Don'ts\n\nDo | Don't\n--- | ---\na | b\n";
    assert.equal(findDosAndDontsTable(md)!.bodyRows, 1);
  });

  it('keeps CRLF rows intact', () => {
    const md = "## Do's and Don'ts\r\n\r\n| Do | Dont |\r\n| --- | --- |\r\n| a | b |\r\n";
    const table = findDosAndDontsTable(md)!;
    assert.ok(md.slice(0, table.insertOffset).endsWith('| a | b |'));
  });
});
