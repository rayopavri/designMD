import { test } from 'node:test';
import assert from 'node:assert/strict';
import { INDUSTRIES } from '@/lib/ai/business-profile';
import { INDUSTRY_LABELS, industryFromLabel, usableIndustry } from './industries';
import { taglineFrom } from './bundleListAdapter';

test('every industry has a distinct label', () => {
  const labels = INDUSTRIES.map((i) => INDUSTRY_LABELS[i]);
  assert.equal(new Set(labels).size, labels.length);
  for (const i of INDUSTRIES) assert.equal(industryFromLabel(INDUSTRY_LABELS[i]), i);
});

test('usableIndustry drops other, unknown and empty values', () => {
  assert.equal(usableIndustry('hr-recruiting'), 'hr-recruiting');
  assert.equal(usableIndustry('other'), null);
  assert.equal(usableIndustry('not-a-thing'), null);
  assert.equal(usableIndustry(null), null);
});

test('taglineFrom keeps the whole first sentence', () => {
  assert.equal(
    taglineFrom('A hiring platform that finds engineers for early-stage startups. More text.', 'Aspen'),
    'A hiring platform that finds engineers for early-stage startups.',
  );
  assert.equal(taglineFrom('Version 2.0 of the toolkit ships today. Yes.', 'X'), 'Version 2.0 of the toolkit ships today.');
  assert.equal(taglineFrom('No full stop here', 'X'), 'No full stop here');
  assert.equal(taglineFrom('', 'Title'), 'Title');
});
