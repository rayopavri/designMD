import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { checkOwnerAction } from './owner-actions';

describe('checkOwnerAction', () => {
  it('lets owners delete anything that is not already deleted', () => {
    for (const status of ['personal', 'pending_review', 'published', 'flagged', 'rejected']) {
      assert.deepEqual(checkOwnerAction('delete', status, true), { ok: true }, status);
    }
    assert.equal(checkOwnerAction('delete', 'archived', true).ok, false);
  });

  it('only unpublishes published design skills', () => {
    assert.deepEqual(checkOwnerAction('unpublish', 'published', true), { ok: true });
    assert.equal(checkOwnerAction('unpublish', 'personal', true).ok, false);
  });

  it('re-runs drafts made from a URL, never published or upload-made ones', () => {
    assert.deepEqual(checkOwnerAction('regenerate', 'personal', true), { ok: true });
    assert.deepEqual(checkOwnerAction('regenerate', 'pending_review', true), { ok: true });
    assert.equal(checkOwnerAction('regenerate', 'personal', false).ok, false);
    assert.equal(checkOwnerAction('regenerate', 'published', true).ok, false);
    assert.equal(checkOwnerAction('regenerate', 'rejected', true).ok, false);
    assert.equal(checkOwnerAction('regenerate', 'flagged', true).ok, false);
  });
});
