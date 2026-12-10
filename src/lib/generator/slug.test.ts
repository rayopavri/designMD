import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { DRAFT_SLUG_SUFFIX, draftSlug, isDraftSlug, slugRoot } from './slug';

describe('draft addresses', () => {
  it('are the brand name plus an unguessable tail', () => {
    const slug = draftSlug('Stripe, Inc.');
    assert.match(slug, /^stripe-inc-draft-[a-z0-9]{10}$/);
    assert.equal(isDraftSlug(slug), true);
    assert.notEqual(draftSlug('Stripe'), draftSlug('Stripe'));
  });

  it('never stack two tails when a published one is taken back to draft', () => {
    const once = draftSlug('linear');
    const twice = draftSlug(once);
    assert.equal(slugRoot(twice), 'linear');
    assert.equal(twice.match(/-draft-/g)?.length, 1);
  });

  it('keeps the readable part when published', () => {
    assert.equal(slugRoot('notion-draft-a1b2c3d4e5'), 'notion');
    assert.equal(slugRoot('notion-2'), 'notion-2');
    assert.equal(isDraftSlug('notion-2'), false);
    assert.equal(isDraftSlug('my-draft-plan'), false);
  });

  it('match the pattern the database migration uses', () => {
    assert.equal(DRAFT_SLUG_SUFFIX.source, '-draft-[a-z0-9]{10}$');
  });
});
