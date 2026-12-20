import { describe, it, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clipText,
  MAP_CLIENT_TIMEOUT_MS,
  MAP_SERVER_TIMEOUT_MS,
  mergePageText,
  PAGE_TEXT_BUDGET,
  pickSubpages,
} from './firecrawl';

const BASE = 'https://acme.com';

test('pickSubpages takes one page per type, in priority order', () => {
  const picked = pickSubpages(
    [
      'https://acme.com/',
      'https://acme.com/blog',
      'https://acme.com/blog/launch-week',
      'https://acme.com/careers',
      'https://acme.com/privacy',
      'https://acme.com/docs/getting-started',
      'https://acme.com/docs',
      'https://www.acme.com/pricing',
      'https://acme.com/pricing/enterprise',
      'https://acme.com/features',
      'https://acme.com/signup',
      'https://acme.com/press',
      'https://other.com/pricing',
      'https://acme.com/brochure.pdf',
    ],
    BASE,
  );
  assert.deepEqual(picked, [
    { url: 'https://acme.com/press', type: 'brand' },
    { url: 'https://www.acme.com/pricing', type: 'pricing' },
    { url: 'https://acme.com/features', type: 'product' },
    { url: 'https://acme.com/signup', type: 'signup' },
  ]);
});

test('pickSubpages falls back to docs and a blog post, never the blog index', () => {
  const picked = pickSubpages(
    ['https://acme.com/blog', 'https://acme.com/blog/how-we-design', 'https://acme.com/docs'],
    BASE,
  );
  assert.deepEqual(picked, [
    { url: 'https://acme.com/docs', type: 'docs' },
    { url: 'https://acme.com/blog/how-we-design', type: 'article' },
  ]);
});

test('pickSubpages prefers unlocalized paths but accepts a localized one', () => {
  assert.deepEqual(pickSubpages(['https://acme.com/fr/pricing', 'https://acme.com/pricing'], BASE), [
    { url: 'https://acme.com/pricing', type: 'pricing' },
  ]);
  assert.deepEqual(pickSubpages(['https://acme.com/de/pricing'], BASE), [
    { url: 'https://acme.com/de/pricing', type: 'pricing' },
  ]);
});

test('pickSubpages respects the limit and bad input', () => {
  assert.equal(pickSubpages(['https://acme.com/pricing', 'https://acme.com/features'], BASE, 1).length, 1);
  assert.deepEqual(pickSubpages(['not a url'], BASE), []);
  assert.deepEqual(pickSubpages(['https://acme.com/pricing'], 'not a url'), []);
});

test('clipText cuts at a nearby line break', () => {
  assert.equal(clipText('short', 10), 'short');
  assert.equal(clipText('line one\nline two', 11), 'line one');
  assert.equal(clipText('abcdefghij', 4), 'abcd');
});

test('mergePageText keeps every subpage within the budget', () => {
  const home = 'H'.repeat(50_000);
  const subs = ['pricing', 'product', 'signup', 'brand'].map((type) => ({
    type,
    path: `/${type}`,
    markdown: `${type} `.repeat(2_000),
  }));
  const merged = mergePageText(home, subs);
  assert.ok(merged.length <= PAGE_TEXT_BUDGET, `merged ${merged.length} > ${PAGE_TEXT_BUDGET}`);
  for (const s of subs) assert.ok(merged.includes(`Page: ${s.type} (/${s.type})`));
  assert.ok(merged.startsWith('HHHH'));
});

test('mergePageText gives the homepage what short subpages leave', () => {
  const merged = mergePageText('H'.repeat(20_000), [{ type: 'pricing', path: '/pricing', markdown: 'Plans' }]);
  assert.ok(merged.length <= PAGE_TEXT_BUDGET);
  assert.ok(merged.length > PAGE_TEXT_BUDGET - 100);
  assert.ok(merged.endsWith('Plans'));
});

describe('map timeouts', () => {
  // Measured 2026-12-20: Firecrawl maps of marketing sites took 4-8s, and a
  // 3s server limit failed about 80% of them, dropping every subpage.
  it('gives Firecrawl long enough to map a typical site', () => {
    assert.ok(MAP_SERVER_TIMEOUT_MS >= 8_000);
  });

  it('waits on the client longer than the server limit', () => {
    assert.ok(MAP_CLIENT_TIMEOUT_MS > MAP_SERVER_TIMEOUT_MS);
  });
});
