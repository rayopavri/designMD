import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ThinkingLevel } from '@google/genai';
import type { FirecrawlBranding } from '@/lib/ai/firecrawl';
import { compactBranding, extractThinkingConfig } from './prompt-inputs';

test('compactBranding keeps design values and drops assets, nulls and empties', () => {
  const branding = {
    colorScheme: 'dark',
    logo: 'https://cdn.example.com/logo.svg',
    images: { logo: 'https://x/logo.png', favicon: 'https://x/f.ico', ogImage: null },
    colors: { primary: '#FF5900', secondary: '', accent: undefined },
    typography: { fontFamilies: { primary: 'Inter' }, fontSizes: {} },
    fonts: [{ family: 'Inter', url: 'https://fonts.gstatic.com/inter.woff2' }],
    spacing: { baseUnit: 8, padding: {} },
    components: { buttonPrimary: { background: '#FF5900', borderRadius: '12px' }, input: {} },
    personality: { tone: 'modern', energy: 'medium', targetAudience: 'developers' },
    metadata: { anything: 'not read by the prompt' },
  } as unknown as FirecrawlBranding;

  assert.deepEqual(compactBranding(branding), {
    colorScheme: 'dark',
    colors: { primary: '#FF5900' },
    typography: { fontFamilies: { primary: 'Inter' } },
    fonts: [{ family: 'Inter' }],
    spacing: { baseUnit: 8 },
    components: { buttonPrimary: { background: '#FF5900', borderRadius: '12px' } },
    personality: { tone: 'modern', energy: 'medium', targetAudience: 'developers' },
  });
});

test('compactBranding returns null for missing or empty branding', () => {
  assert.equal(compactBranding(null), null);
  assert.equal(compactBranding({ logo: 'https://x/logo.svg', colors: {} } as FirecrawlBranding), null);
});

test('compactBranding drops data URIs and oversized strings', () => {
  const out = compactBranding({
    colors: { primary: '#000000' },
    icons: { style: 'data:image/svg+xml;base64,AAAA', primaryColor: 'x'.repeat(400) },
  } as unknown as FirecrawlBranding);
  assert.deepEqual(out, { colors: { primary: '#000000' } });
});

test('extractThinkingConfig leaves the model default when unset', () => {
  assert.deepEqual(extractThinkingConfig(undefined), {});
  assert.deepEqual(extractThinkingConfig('low'), { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } });
});
