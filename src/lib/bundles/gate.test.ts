import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GATE_TEASER_LINES, designMdTeaser, redactBundleForViewer } from './gate';

const fullSpec = [
  '---',
  'version: alpha',
  'name: Acme',
  'colors:',
  '  primary: "#5E6AD2"',
  '  canvas: "#FFFFFF"',
  ...Array.from({ length: 60 }, (_, i) => `# line ${i}`),
  '---',
  'SECRET_TAIL_SECTION',
].join('\n');

const bundle = {
  slug: 'acme',
  title: 'Acme',
  designMd: fullSpec,
  companionPrompt: 'SECRET_COMPANION_PROMPT',
};

describe('redactBundleForViewer', () => {
  it('returns the full bundle to a signed-in viewer', () => {
    const out = redactBundleForViewer(bundle, true);
    assert.equal(out.designMd, fullSpec);
    assert.equal(out.companionPrompt, 'SECRET_COMPANION_PROMPT');
    assert.equal(out.gated, undefined);
  });

  it('never gives a signed-out viewer the full spec or the companion prompt', () => {
    const out = redactBundleForViewer(bundle, false);
    assert.equal(out.gated, true);
    assert.equal(out.companionPrompt, '');
    assert.ok(!JSON.stringify(out).includes('SECRET_TAIL_SECTION'));
    assert.ok(!JSON.stringify(out).includes('SECRET_COMPANION_PROMPT'));
    assert.equal(out.designMd!.split('\n').length, GATE_TEASER_LINES);
    assert.equal(out.designMdLineCount, fullSpec.split('\n').length);
  });

  it('keeps metadata and does not mutate the input', () => {
    const out = redactBundleForViewer(bundle, false);
    assert.equal(out.slug, 'acme');
    assert.equal(bundle.designMd, fullSpec);
  });

  it('attaches preview tokens parsed from the full spec', () => {
    const out = redactBundleForViewer(bundle, false);
    assert.ok(out.previewTokens);
  });

  it('handles a bundle whose DESIGN.md is not written yet', () => {
    const out = redactBundleForViewer({ designMd: null, companionPrompt: 'x' }, false);
    assert.equal(out.designMd, null);
    assert.equal(out.companionPrompt, '');
    assert.equal(out.designMdLineCount, 0);
  });
});

describe('designMdTeaser', () => {
  it('keeps short specs whole', () => {
    assert.equal(designMdTeaser('a\nb'), 'a\nb');
  });
});
