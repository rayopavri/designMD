import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildBrandUserPrompt,
  buildSpecUserPrompt,
  extractCompanionText,
  normalizeCompanionOutput,
  SYSTEM_PROMPT,
} from './generate-companion-prompt';

describe('extractCompanionText', () => {
  it('returns text blocks that include Anthropic citations and excludes thinking blocks', () => {
    const result = extractCompanionText([
      { type: 'thinking', thinking: 'Internal reasoning', signature: 'signature' },
      { type: 'text', text: 'First paragraph', citations: [] },
      { type: 'text', text: 'Second paragraph', citations: null },
    ]);

    assert.equal(result, 'First paragraph\nSecond paragraph');
  });
});

describe('normalizeCompanionOutput', () => {
  const body = '## Role\nYou are an AI assistant.\n\n## Output contract\n**Must:** use tokens.';

  it('leaves clean input unchanged', () => {
    assert.equal(normalizeCompanionOutput(body), body);
  });

  it('strips a wrapping fence and preamble with CRLF line endings', () => {
    const crlf = 'Here is the companion prompt:\r\n```markdown\r\n' + body.replace(/\n/g, '\r\n') + '\r\n```';
    assert.equal(normalizeCompanionOutput(crlf), body.replace(/\n/g, '\r\n'));
  });

  it('strips a single markdown fence wrapping the whole output', () => {
    assert.equal(normalizeCompanionOutput('```markdown\n' + body + '\n```'), body);
    assert.equal(normalizeCompanionOutput('```\n' + body + '\n```\n'), body);
  });

  it('strips a leading preamble line', () => {
    assert.equal(normalizeCompanionOutput('Here is the companion prompt:\n\n' + body), body);
    assert.equal(normalizeCompanionOutput("Sure, here's the companion prompt for Acme:\n" + body), body);
  });

  it('strips a preamble together with a wrapping fence, in either order', () => {
    assert.equal(normalizeCompanionOutput('Here is the companion prompt:\n```markdown\n' + body + '\n```'), body);
    assert.equal(normalizeCompanionOutput('```md\nHere’s the companion prompt:\n\n' + body + '\n```'), body);
  });

  it('preserves inner code fences and does not truncate', () => {
    const withInner = body + '\n\nExample:\n```css\n.button { color: var(--primary); }\n```\n\nTrailing line.';
    assert.equal(normalizeCompanionOutput(withInner), withInner);
    assert.equal(normalizeCompanionOutput('```markdown\n' + withInner + '\n```'), withInner);
  });
});

describe('SYSTEM_PROMPT', () => {
  it('requires the new sections in order', () => {
    const order = [
      '## Role',
      '## How to use design.md',
      '## Files to reference',
      '## Output contract',
      '## When in doubt',
      '## Self-check before output',
    ].map((h) => SYSTEM_PROMPT.indexOf(h));
    assert.ok(order.every((i) => i >= 0), 'every section heading is present');
    assert.deepEqual([...order].sort((a, b) => a - b), order);
  });

  it('carries placeholder file paths and the override line', () => {
    assert.match(SYSTEM_PROMPT, /- Tokens: <path to your tokens\/theme file>/);
    assert.match(SYSTEM_PROMPT, /- Canonical button: <path to your Button component>/);
    assert.match(SYSTEM_PROMPT, /override inferred values in the spec/);
  });

  it('includes the preserve, states, accessibility, and no-invention rules', () => {
    assert.match(SYSTEM_PROMPT, /signature traits the spec calls out/);
    assert.match(SYSTEM_PROMPT, /if none are described, omit brand-specific/);
    assert.match(SYSTEM_PROMPT, /loading, empty, and error states/);
    assert.match(SYSTEM_PROMPT, /long text \/ overflow/);
    assert.match(SYSTEM_PROMPT, /44×44px/);
    assert.match(SYSTEM_PROMPT, /mobile input types/);
    assert.match(SYSTEM_PROMPT, /colour alone/);
    assert.match(SYSTEM_PROMPT, /Never invent brand facts/);
    assert.match(SYSTEM_PROMPT, /Do not copy structure verbatim; adapt/);
  });

  it('sets a ~350 word target with a 500 word hard cap', () => {
    assert.match(SYSTEM_PROMPT, /~350 words/);
    assert.match(SYSTEM_PROMPT, /500 words is the hard cap/);
    assert.doesNotMatch(SYSTEM_PROMPT, /350 is the hard cap|450 words/);
  });

  it('no longer contains brand-specific mechanics in the examples', () => {
    for (const phrase of [
      'accent color underline',
      'accent underline',
      'full-bleed image',
      'color blocks, not outlines',
      'desaturate',
      'the brand reads round',
    ]) {
      assert.ok(!SYSTEM_PROMPT.includes(phrase), `unexpected phrase: ${phrase}`);
    }
  });
});

describe('companion user prompts', () => {
  const brand = {
    name: 'Acme', tagline: '', brandTone: '', overview: '', colors: [], typography: [],
    rounded: [], spacing: [], components: [], layoutNotes: '', shapesNotes: '', dos: [], donts: [],
  } as unknown as Parameters<typeof buildBrandUserPrompt>[0]['brand'];

  for (const [name, prompt] of [
    ['brand', buildBrandUserPrompt({ brandName: 'Acme', brand, designStyles: [] })],
    ['spec', buildSpecUserPrompt({ brandName: 'Acme', designMd: '# Acme\n', designStyles: [] })],
  ] as const) {
    it(`${name} prompt puts the data first and the constraints on the last line`, () => {
      const lines = prompt.split('\n');
      const last = lines[lines.length - 1];
      assert.ok(prompt.lastIndexOf('```') < prompt.indexOf(last));
      assert.match(last, /Output only the markdown/);
      assert.match(last, /500 words/);
      assert.match(last, /invent nothing/);
    });
  }
});
