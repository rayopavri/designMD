import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyFontFeatures, normalizeFeatures } from './font-features';
import { buildYamlFrontMatter } from '@/lib/ai/generate-design-md';
import type { ExtractedBrand } from '@/lib/ai/gemini';
import type { PageMeasurement } from './measure-page';

const group = (family: string, size: number, features: string, chars: number) => ({
  family, size, weight: 400, lh: '1.4', ls: 'normal', tt: 'none', features, chars, roles: { body: 1 },
});

const brand = (): ExtractedBrand =>
  ({
    name: 'Acme',
    colors: [],
    typography: [
      { name: 'display-lg', fontFamily: 'Sohne, sans-serif', fontSize: '48px', rationale: 'Hero' },
      { name: 'body-md', fontFamily: 'Sohne', fontSize: '1rem', rationale: 'Body' },
    ],
    rounded: [],
    spacing: [],
    components: [],
  }) as unknown as ExtractedBrand;

test('normalises computed font-feature-settings to the features switched on', () => {
  assert.equal(normalizeFeatures('"ss01", "tnum" 1, "liga" 0'), "'ss01', 'tnum'");
  assert.equal(normalizeFeatures('normal'), '');
  assert.equal(normalizeFeatures("'SS01' on"), "'ss01'");
});

test('copies features to the token whose family and size they were measured on', () => {
  const m = { v: 1, typography: [group('Sohne', 48, '"ss01"', 300), group('Sohne', 16, '', 5000), group('Sohne', 16, '"ss01"', 100)] } as PageMeasurement;
  const out = applyFontFeatures(brand(), m);
  assert.equal(out.typography[0].fontFeature, "'ss01'");
  // Most 16px text has no features, so body-md gets none.
  assert.equal(out.typography[1].fontFeature, undefined);
  assert.match(buildYamlFrontMatter(out), /fontFeature: "'ss01'"/);
});

test('adds a tabular level when enough numbers use tnum, once', () => {
  const m = { v: 1, typography: [group('Sohne', 16, '', 5000), group('Sohne', 14, '"tnum"', 400)] } as PageMeasurement;
  const out = applyFontFeatures(applyFontFeatures(brand(), m), m);
  const tab = out.typography.filter((t) => t.name === 'numeric-tabular');
  assert.equal(tab.length, 1);
  assert.equal(tab[0].fontFeature, "'tnum'");
  assert.equal(tab[0].fontSize, '14px');
  assert.equal(tab[0].confidence, 'observed');
});

test('no tabular level for a few stray tnum characters, and no change without features', () => {
  const few = { v: 1, typography: [group('Sohne', 14, '"tnum"', 40)] } as PageMeasurement;
  assert.ok(!applyFontFeatures(brand(), few).typography.some((t) => t.name === 'numeric-tabular'));
  const none = { v: 1, typography: [group('Sohne', 16, '', 5000)] } as PageMeasurement;
  const b = brand();
  assert.equal(applyFontFeatures(b, none), b);
});
