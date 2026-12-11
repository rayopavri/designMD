import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseAuthorPhasePayload } from './phase-payload';
import { analyzeMeasurement, factsForAuthor } from './measure-analysis';
import { measuredFactsBlock } from '@/lib/ai/generate-design-md';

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
  assert.ok(block.includes(JSON.stringify(facts)));
  assert.match(block, /## Content Style/);
  assert.match(block, /absent/);
});
