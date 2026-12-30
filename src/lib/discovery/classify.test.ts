import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AI_GENERATED_PENALTY,
  buildClassifierMessage,
  ClassificationSchema,
  compositeScore,
  parsePageMetadata,
  rejectionReason,
} from './classify';

const base = {
  isSafe: true,
  isRelevant: true,
  isAiGenerated: false,
  contentQuality: 80,
  specificityScore: 60,
  suggestedCategory: 'productivity-saas' as const,
  suggestedStyle: ['minimal'],
  notes: 'Clear product site.',
};

describe('discovery classifier', () => {
  it('validates the tool output and drops unknown styles', () => {
    const parsed = ClassificationSchema.parse({ ...base, suggestedStyle: ['Minimal', 'neon', 'dark-mode'] });
    assert.deepEqual(parsed.suggestedStyle, ['minimal', 'dark-mode']);
    assert.throws(() => ClassificationSchema.parse({ ...base, suggestedCategory: 'gaming' }));
    assert.equal(ClassificationSchema.parse({ ...base, suggestedCategory: 'none' }).suggestedCategory, null);
    assert.throws(() => ClassificationSchema.parse({ ...base, contentQuality: 140 }));
  });

  it('scores in code: weighted, penalised for templates, zero when unsafe or irrelevant', () => {
    const c = ClassificationSchema.parse(base);
    assert.equal(compositeScore(c), 71);
    assert.equal(compositeScore({ ...c, isAiGenerated: true }), 71 - AI_GENERATED_PENALTY);
    assert.equal(compositeScore({ ...c, isSafe: false }), 0);
    assert.equal(compositeScore({ ...c, isRelevant: false }), 0);
    assert.equal(compositeScore({ ...c, contentQuality: 0, specificityScore: 0, isAiGenerated: true }), 0);
  });

  it('rejects unsafe before irrelevant', () => {
    const c = ClassificationSchema.parse(base);
    assert.equal(rejectionReason(c), null);
    assert.equal(rejectionReason({ ...c, isRelevant: false }), 'classifier_irrelevant');
    assert.equal(rejectionReason({ ...c, isSafe: false, isRelevant: false }), 'classifier_unsafe');
  });

  it('reads head metadata in either attribute order', () => {
    const meta = parsePageMetadata(
      '<html><head><title> Rocket &amp; Co | Launch </title>' +
        '<meta content="Ship faster." name="description">' +
        '<meta property="og:site_name" content="Rocket"></head></html>',
    );
    assert.deepEqual(meta, { title: 'Rocket & Co | Launch', description: 'Ship faster.', siteName: 'Rocket' });
  });

  it('wraps candidate data as untrusted and lists the allowed values', () => {
    const msg = buildClassifierMessage(
      { source: 'hackernews', sourceUrl: 'https://rocket.dev', rawContent: '{"title":"Show HN: Rocket"}' },
      null,
    );
    assert.match(msg, /^<candidate>/);
    assert.match(msg, /Show HN: Rocket/);
    assert.match(msg, /page: could not be fetched/);
    assert.match(msg, /Allowed categories: productivity-saas/);
  });
});

it('parsePageMetadata decodes entities once', () => {
  assert.equal(parsePageMetadata('<title>Use &amp;lt;b&amp;gt; &amp; more</title>').title, 'Use &lt;b&gt; & more');
});
