import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  ABANDONED_DRAFT_AGE_MS,
  STALE_DRAFT_AGE_MS,
  decideExistingBundle,
  existingBundleBody,
  type ExistingBundleFacts,
  type ExistingBundleReason,
} from './existing-bundle';
import { existingBundleMessage } from './start-errors';

const NOW = Date.parse('2026-12-10T12:00:00Z');
const ago = (ms: number) => new Date(NOW - ms);
const facts = (over: Partial<ExistingBundleFacts>): ExistingBundleFacts => ({
  status: 'personal',
  createdBy: 'owner',
  hasDesignMd: true,
  createdAt: ago(60_000),
  updatedAt: ago(60_000),
  publishedAt: null,
  ...over,
});

describe('decideExistingBundle', () => {
  it('frees an empty draft left by a failed run', () => {
    const old = ago(ABANDONED_DRAFT_AGE_MS + 1);
    const d = decideExistingBundle(facts({ hasDesignMd: false, createdAt: old, updatedAt: old }), 'me', NOW);
    assert.deepEqual(d, { kind: 'free', why: 'abandoned' });
  });

  it('does not free an old draft that was touched recently', () => {
    const d = decideExistingBundle(facts({ hasDesignMd: false, createdAt: ago(STALE_DRAFT_AGE_MS) }), 'me', NOW);
    assert.deepEqual(d, { kind: 'block', reason: 'in_progress' });
  });

  it('keeps a run that is still being written', () => {
    const d = decideExistingBundle(facts({ hasDesignMd: false }), 'me', NOW);
    assert.deepEqual(d, { kind: 'block', reason: 'in_progress' });
  });

  it('never frees a published design skill', () => {
    const d = decideExistingBundle(facts({ status: 'published', updatedAt: ago(STALE_DRAFT_AGE_MS * 10) }), 'me', NOW);
    assert.deepEqual(d, { kind: 'block', reason: 'published' });
  });

  it('points owners at their own draft', () => {
    const d = decideExistingBundle(facts({ createdBy: 'me', updatedAt: ago(STALE_DRAFT_AGE_MS * 2) }), 'me', NOW);
    assert.deepEqual(d, { kind: 'block', reason: 'yours' });
  });

  it("never takes over a signed-in person's draft, however old", () => {
    const d = decideExistingBundle(facts({ updatedAt: ago(STALE_DRAFT_AGE_MS * 5) }), 'me', NOW);
    assert.deepEqual(d, { kind: 'block', reason: 'draft_private' });
  });

  it('never takes over a draft that was published and then unpublished', () => {
    const d = decideExistingBundle(
      facts({ createdBy: null, publishedAt: ago(STALE_DRAFT_AGE_MS * 2), updatedAt: ago(STALE_DRAFT_AGE_MS * 2) }),
      'me',
      NOW,
    );
    assert.deepEqual(d, { kind: 'block', reason: 'draft_private' });
  });

  it('recognises an anonymous creator by their browser', () => {
    const d = decideExistingBundle(facts({ createdBy: null }), null, NOW, true);
    assert.deepEqual(d, { kind: 'block', reason: 'yours' });
  });

  it("holds an anonymous visitor's recent draft", () => {
    assert.deepEqual(decideExistingBundle(facts({ createdBy: null }), 'me', NOW), { kind: 'block', reason: 'draft_held' });
  });

  it("lets a signed-in user take over an anonymous week-old draft", () => {
    const stale = facts({ createdBy: null, updatedAt: ago(STALE_DRAFT_AGE_MS + 1) });
    assert.deepEqual(decideExistingBundle(stale, 'me', NOW), { kind: 'free', why: 'stale_draft' });
    assert.deepEqual(decideExistingBundle(stale, null, NOW), { kind: 'block', reason: 'draft_stale_sign_in' });
  });

  it('leaves drafts waiting for review to the editors', () => {
    const d = decideExistingBundle(facts({ status: 'pending_review', updatedAt: ago(STALE_DRAFT_AGE_MS * 3) }), 'me', NOW);
    assert.deepEqual(d, { kind: 'block', reason: 'in_review' });
  });
});

describe('existingBundleBody (each 409 reason)', () => {
  const ALL: ExistingBundleReason[] = [
    'published',
    'yours',
    'in_progress',
    'in_review',
    'draft_held',
    'draft_private',
    'draft_stale_sign_in',
  ];

  it('links only to a published design skill or your own', () => {
    for (const reason of ALL) {
      const body = existingBundleBody(reason, 'acme');
      assert.equal(body.reason, reason);
      const shouldLink = reason === 'published' || reason === 'yours';
      assert.equal(body.existingBundleSlug, shouldLink ? 'acme' : undefined, reason);
    }
  });

  it('has plain-language copy for every reason', () => {
    for (const reason of ALL) {
      const message = existingBundleMessage(reason);
      assert.ok(message.length > 20, reason);
      assert.doesNotMatch(message, /bundle|409|_/i, reason);
    }
  });
});

