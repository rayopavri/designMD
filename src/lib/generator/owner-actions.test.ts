import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { checkOwnerAction, checkSubmitQuality } from './owner-actions';

describe('checkOwnerAction', () => {
  it('lets owners delete anything that is not already deleted', () => {
    for (const status of ['personal', 'pending_review', 'published', 'flagged', 'rejected']) {
      assert.deepEqual(checkOwnerAction('delete', status, true), { ok: true }, status);
    }
    assert.equal(checkOwnerAction('delete', 'archived', true).ok, false);
  });

  it('only unpublishes published DESIGN.md files', () => {
    assert.deepEqual(checkOwnerAction('unpublish', 'published', true), { ok: true });
    assert.equal(checkOwnerAction('unpublish', 'personal', true).ok, false);
  });

  it('re-runs drafts made from a URL, never published or upload-made ones', () => {
    assert.deepEqual(checkOwnerAction('regenerate', 'personal', true), { ok: true });
    assert.equal(checkOwnerAction('regenerate', 'pending_review', true).ok, false);
    assert.equal(checkOwnerAction('regenerate', 'personal', false).ok, false);
    assert.equal(checkOwnerAction('regenerate', 'published', true).ok, false);
    assert.equal(checkOwnerAction('regenerate', 'rejected', true).ok, false);
    assert.equal(checkOwnerAction('regenerate', 'flagged', true).ok, false);
  });
});

describe('submit and withdraw', () => {
  it('submits private drafts and withdraws drafts in review', () => {
    assert.deepEqual(checkOwnerAction('submit', 'personal', true), { ok: true });
    assert.equal(checkOwnerAction('submit', 'published', true).ok, false);
    assert.deepEqual(checkOwnerAction('withdraw', 'pending_review', true), { ok: true });
    assert.equal(checkOwnerAction('withdraw', 'personal', true).ok, false);
  });
});

describe('checkSubmitQuality', () => {
  const notes = (errors: number) => `Linter: PASS\nFindings: errors=${errors} warnings=2 infos=1`;

  it('passes a clean draft with a high enough quality score', () => {
    assert.deepEqual(checkSubmitQuality({ hasDesignMd: true, coverageScore: 55, reviewNotes: notes(0) }), { ok: true });
  });

  it('explains every reason it is held back', () => {
    const r = checkSubmitQuality({ hasDesignMd: true, coverageScore: 20, reviewNotes: notes(2) });
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.equal(r.reasons.length, 2);
      assert.match(r.reasons[0], /2 errors/);
      assert.match(r.reasons[1], /20\/100/);
    }
  });

  it('holds back a draft just under the quality bar', () => {
    const r = checkSubmitQuality({ hasDesignMd: true, coverageScore: 49, reviewNotes: notes(0) });
    assert.equal(r.ok, false);
  });

  it('refuses drafts that were never checked or are still being written', () => {
    assert.equal(checkSubmitQuality({ hasDesignMd: true, coverageScore: 80, reviewNotes: null }).ok, false);
    assert.equal(checkSubmitQuality({ hasDesignMd: false, coverageScore: 80, reviewNotes: notes(0) }).ok, false);
  });
});
