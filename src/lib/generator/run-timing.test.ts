import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { COMPANION_GIVE_UP_MS, RUN_LEASE_MS, RUN_REPORTED_TIMEOUT_MS } from './run-timing';
import { ABANDONED_DRAFT_AGE_MS } from './existing-bundle';

describe('run timings', () => {
  it('keep their order: lease < reported timeout < abandoned draft', () => {
    // A worker may legitimately run for 300s (Vercel limit) without progress.
    assert.ok(RUN_LEASE_MS > 300_000);
    assert.ok(RUN_LEASE_MS < RUN_REPORTED_TIMEOUT_MS);
    assert.ok(RUN_REPORTED_TIMEOUT_MS < ABANDONED_DRAFT_AGE_MS);
  });

  it('give a lost companion time to be re-sent before saying it is not coming', () => {
    assert.ok(COMPANION_GIVE_UP_MS > RUN_LEASE_MS + 60_000);
  });
});
