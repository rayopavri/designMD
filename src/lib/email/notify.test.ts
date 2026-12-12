import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isNewlyCreatedUser } from './notify';

describe('first sign-in detection', () => {
  it('is true only while created_at and last_seen_at are the same instant', () => {
    const t = new Date('2026-12-13T10:00:00.123Z');
    const now = t.getTime() + 2_000;
    assert.equal(isNewlyCreatedUser({ createdAt: t, lastSeenAt: new Date(t) }, now), true);
    assert.equal(isNewlyCreatedUser({ createdAt: t, lastSeenAt: new Date(t.getTime() + 1) }, now), false);
    // An old row returned unchanged by the account-linking fallback.
    assert.equal(isNewlyCreatedUser({ createdAt: t, lastSeenAt: new Date(t) }, t.getTime() + 86_400_000), false);
  });
});
