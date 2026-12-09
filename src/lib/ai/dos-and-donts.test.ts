import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { findDosAndDontsSection } from './dos-and-donts';

describe('findDosAndDontsSection', () => {
  it('captures the table rows up to the next section', () => {
    const md = "## Do's and Don'ts\n\n| Do | Dont |\n| --- | --- |\n| a | b |\n| c | d |\n\n## Next\n\n| x | y |\n";
    const found = findDosAndDontsSection(md);
    assert.ok(found);
    assert.equal(found.section.match(/^\|[^\n]+\|/gm)?.length, 4);
    assert.doesNotMatch(found.section, /## Next/);
  });

  it('returns null when the heading is missing', () => {
    assert.equal(findDosAndDontsSection('## Colors\n\ntext\n'), null);
  });
});
