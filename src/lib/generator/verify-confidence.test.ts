import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ExtractedBrand } from '@/lib/ai/gemini';
import type { FirecrawlBranding } from '@/lib/ai/firecrawl';
import { collectEvidence, toPx, verifyConfidence } from './verify-confidence';

const measurement = {
  v: 1,
  pageBg: '#0B0B0F',
  colors: [
    { hex: '#0B0B0F', bg: 1000, text: 0, border: 0, cta: 0 },
    { hex: '#FF5900', bg: 50, text: 0, border: 0, cta: 2 },
  ],
  typography: [
    { family: 'Inter', size: 16, weight: 400, lh: '24px', ls: 'normal', tt: 'none', features: '', chars: 900, roles: { body: 10 } },
    { family: 'Inter', size: 56, weight: 700, lh: '62px', ls: '-1.12px', tt: 'none', features: '', chars: 20, roles: { h1: 1 } },
  ],
  radius: { button: { '12px': 3 }, badge: { full: 1 } },
  spacing: { '8': 10, '16': 6, '24': 4 },
  css: { states: [{ sel: '.btn:hover', state: 'hover', decl: { 'background-color': '#FF7A33' } }] },
} as never;

function brand(): ExtractedBrand {
  return {
    colors: [
      { name: 'primary', hex: '#FF5900', rationale: '', confidence: 'inferred' },
      { name: 'primary-hover', hex: '#FF7A33', rationale: '' },
      { name: 'secondary', hex: '#3366FF', rationale: '', confidence: 'observed' },
      { name: 'brand-dark', hex: '#123456', rationale: '' },
    ],
    typography: [
      { name: 'display-lg', fontFamily: 'Inter', fontSize: '3.5rem', rationale: '', confidence: 'inferred' },
      { name: 'body-md', fontFamily: '"Inter", sans-serif', fontSize: '16px', rationale: '' },
      { name: 'headline-md', fontFamily: 'Inter', fontSize: '30px', rationale: '', confidence: 'observed' },
      { name: 'mono', fontFamily: 'JetBrains Mono', fontSize: '14px', rationale: '', confidence: 'observed' },
    ],
    rounded: [
      { name: 'md', value: '12px', confidence: 'inferred' },
      { name: 'full', value: '9999px' },
      { name: 'lg', value: '20px', confidence: 'observed' },
    ],
    spacing: [
      { name: 'sm', value: '8px' },
      { name: 'xl', value: '40px', confidence: 'observed' },
    ],
  } as unknown as ExtractedBrand;
}

test('toPx reads px and rem', () => {
  assert.equal(toPx('16px'), 16);
  assert.equal(toPx('1.5rem'), 24);
  assert.equal(toPx('1.5'), 1.5);
  assert.equal(toPx('clamp(1rem, 2vw, 2rem)'), null);
});

test('verifyConfidence marks measured values observed and unmeasured claims inferred', () => {
  const evidence = collectEvidence({ measurement, computed: { cssVariables: { 'color-brand-dark': '#123456' } } as never });
  const { brand: out, upgraded, downgraded } = verifyConfidence(brand(), evidence);
  const conf = (list: Array<{ name: string; confidence?: string }>) => Object.fromEntries(list.map((t) => [t.name, t.confidence]));

  assert.deepEqual(conf(out.colors), {
    primary: 'observed', // measured on the CTA
    'primary-hover': 'observed', // in a :hover rule
    secondary: 'inferred', // claimed observed, never measured
    'brand-dark': 'observed', // declared in a CSS variable
  });
  assert.deepEqual(conf(out.typography), {
    'display-lg': 'observed', // 3.5rem = 56px, measured on the h1
    'body-md': 'observed',
    'headline-md': 'inferred', // 30px never measured
    mono: 'inferred', // family never loaded or used
  });
  assert.deepEqual(conf(out.rounded), { md: 'observed', full: 'observed', lg: 'inferred' });
  assert.deepEqual(conf(out.spacing), { sm: 'observed', xl: 'inferred' });
  assert.equal(upgraded, 8);
  assert.equal(downgraded, 5);
});

test('collectEvidence includes branding colours and fonts', () => {
  const evidence = collectEvidence({
    measurement: { v: 1 },
    branding: { colors: { accent: '#00AA88' }, fonts: [{ family: 'Söhne' }] } as unknown as FirecrawlBranding,
  });
  assert.deepEqual(evidence.hexes, ['#00AA88']);
  assert.deepEqual(evidence.families, ['söhne']);
});
