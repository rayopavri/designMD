import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseAuthorPhasePayload } from './phase-payload';
import { analyzeMeasurement, factsForAuthor } from './measure-analysis';
import { accessibilityLines, insertAccessibilityFacts, measuredFactsBlock, specValue } from '@/lib/ai/generate-design-md';

const base = {
  bundleId: '6f1c1c6e-3c1a-4d5b-9b9f-2f3c7c1a9e10',
  brand: { name: 'Acme', colors: [], typography: [] },
  scrapedMarkdown: '',
  designStyles: [],
  userFeedback: null,
};

const facts = factsForAuthor(
  analyzeMeasurement(
    JSON.parse(readFileSync(path.join(__dirname, '__fixtures__', 'measurement-dark.json'), 'utf8')),
  ),
);

test('measured facts survive the phase payload round-trip', () => {
  const parsed = parseAuthorPhasePayload(JSON.parse(JSON.stringify({ ...base, measuredFacts: facts })));
  assert.deepEqual(parsed.measuredFacts, facts);
});

test('payloads without measured facts still parse', () => {
  assert.equal('measuredFacts' in parseAuthorPhasePayload(base), false);
});

test('the author block carries the facts and the usage rules', () => {
  const block = measuredFactsBlock(facts).join('\n');
  const { sections, ...rest } = facts;
  assert.ok(block.includes(JSON.stringify(rest)));
  assert.match(block, new RegExp(`Write these optional sections \\(and no others\\): ${sections!.map((s) => `## ${s}`).join(', ')}`));
  assert.match(block, /## Content Style/);
  assert.match(block, /absent/);
});

test('without a section list the author is told to write no optional sections', () => {
  const block = measuredFactsBlock({ ...facts, sections: [] }).join('\n');
  assert.match(block, /Write no optional sections/);
});

test('accessibility bullets come from the measurements, with a fix for every failure', () => {
  const md = '## Do\'s and Don\'ts\n\n| Do | Don\'t |\n\n## Accessibility\n\n- Landmarks: header, nav, main.\n\n## Content Style\n';
  const withFixes = {
    ...facts,
    accessibility: { ...facts.accessibility, focusVisible: false, outlineRemoved: 2, smallTargets: { small: 3, total: 40 } },
    contrastFixes: [{ fg: '#8A8F98', bg: '#FFFFFF', ratio: 3.3, large: false, fixedFg: '#6E737B', fixedRatio: 4.6 }],
  };
  const out = insertAccessibilityFacts(md, withFixes);
  const section = out.slice(out.indexOf('## Accessibility'), out.indexOf('## Content Style'));
  assert.match(section, /^- Contrast: \d+ of \d+ measured/m);
  assert.match(section, /Deviation: `#8A8F98` on `#FFFFFF` is 3.3:1 .*use `#6E737B` \(4.6:1\)/);
  assert.match(section, /no :focus-visible styles/);
  assert.match(section, /3 of 40 interactive elements/);
  // The model's own bullets stay, after the measured ones.
  assert.ok(section.indexOf('Landmarks') > section.indexOf('Contrast'));
  // No Accessibility section, or no facts: unchanged.
  assert.equal(insertAccessibilityFacts('## Overview\n', withFixes), '## Overview\n');
  assert.equal(insertAccessibilityFacts(md, null), md);
  assert.ok(accessibilityLines(withFixes).every((l) => !/fails AA[^;]*$/.test(l)));
});

test('typography values the spec rejects are dropped', () => {
  assert.equal(specValue('normal', false), null);
  assert.equal(specValue('normal', true), null);
  assert.equal(specValue('-0.02em', false), '-0.02em');
  assert.equal(specValue('0', false), '0px');
  assert.equal(specValue('1.5', true), '1.5');
  assert.equal(specValue('1.5', false), null);
  // Percentages are lint errors; they convert to em (letterSpacing) or a multiplier (lineHeight).
  assert.equal(specValue('-4%', false), '-0.04em');
  assert.equal(specValue('-2.5%', false), '-0.025em');
  assert.equal(specValue('120%', true), '1.2');
  assert.equal(specValue('0%', false), '0px');
  assert.equal(specValue('24px', true), '24px');
});
