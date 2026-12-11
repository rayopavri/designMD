import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildProvenanceHeader,
  countTokenConfidence,
  isEnglish,
  normalizePageLanguage,
  parseProvenance,
} from './provenance';
import type { ExtractedBrand } from './gemini';

const wrap = (header: string) => `---\n${header}version: alpha\nname: Acme\n---\n\n## Overview\n`;

describe('provenance header', () => {
  it('round-trips a URL source with a redirect and token counts', () => {
    const header = buildProvenanceHeader({
      kind: 'url',
      sourceUrl: 'https://acme.com',
      capturedUrl: 'https://www.acme.com/us',
      generated: '2026-12-10',
      language: 'fr_FR',
      tokensObserved: 9,
      tokensRated: 12,
    });
    assert.deepEqual(parseProvenance(wrap(header)), {
      kind: 'url',
      sourceUrl: 'https://acme.com',
      capturedUrl: 'https://www.acme.com/us',
      generated: '2026-12-10',
      language: 'fr-FR',
      tokensObserved: 9,
      tokensRated: 12,
      measured: false,
    });
  });

  it('records when observed tokens were checked by a browser measurement', () => {
    const header = buildProvenanceHeader({
      kind: 'url',
      sourceUrl: 'https://acme.com',
      capturedUrl: null,
      generated: '2026-12-10',
      tokensObserved: 9,
      tokensRated: 12,
      measured: true,
    });
    assert.match(header, /observed-by: browser measurement/);
    assert.equal(parseProvenance(wrap(header))?.measured, true);
  });

  it('omits the captured URL when it only differs by www or a trailing slash', () => {
    const header = buildProvenanceHeader({
      kind: 'url',
      sourceUrl: 'https://acme.com',
      capturedUrl: 'https://www.acme.com/',
      generated: '2026-12-10',
      tokensObserved: 0,
      tokensRated: 0,
    });
    assert.doesNotMatch(header, /captured-url/);
    assert.doesNotMatch(header, /tokens-observed/);
  });

  it('marks uploads and has no source URL', () => {
    const header = buildProvenanceHeader({
      kind: 'upload',
      sourceUrl: null,
      capturedUrl: null,
      generated: '2026-12-10',
      tokensObserved: 3,
      tokensRated: 5,
    });
    const parsed = parseProvenance(wrap(header));
    assert.equal(parsed?.kind, 'upload');
    assert.equal(parsed?.sourceUrl, null);
  });

  it('returns null for older files without a header', () => {
    assert.equal(parseProvenance(wrap('')), null);
    assert.equal(parseProvenance(''), null);
    assert.equal(parseProvenance(null), null);
  });
});

describe('countTokenConfidence', () => {
  it('counts observed against rated tokens and ignores unrated ones', () => {
    const brand = {
      colors: [
        { name: 'primary', hex: '#000', rationale: '', confidence: 'observed' },
        { name: 'accent', hex: '#111', rationale: '', confidence: 'inferred' },
        { name: 'ink', hex: '#222', rationale: '' },
      ],
      typography: [{ name: 'body', fontFamily: 'Inter', confidence: 'observed' }],
      rounded: [],
      spacing: [],
      components: [{ name: 'card', confidence: 'inferred' }],
    } as unknown as ExtractedBrand;
    assert.deepEqual(countTokenConfidence(brand), { observed: 2, rated: 4 });
  });
});

describe('page language', () => {
  it('cleans declared language tags and rejects junk', () => {
    assert.equal(normalizePageLanguage('pt_BR'), 'pt-BR');
    assert.equal(normalizePageLanguage(' DE '), 'de');
    assert.equal(normalizePageLanguage('en-US, en'), 'en-US');
    assert.equal(normalizePageLanguage('<script>'), null);
    assert.equal(normalizePageLanguage(42), null);
  });

  it('treats any English variant (or unknown) as English', () => {
    assert.ok(isEnglish('en-GB'));
    assert.ok(isEnglish(null));
    assert.ok(!isEnglish('es'));
  });
});
