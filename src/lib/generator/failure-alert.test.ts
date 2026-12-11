import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { shouldAlert, shouldAlertVolume } from './failure-alert';

describe('generation failure alert', () => {
  it('fires when at least 5 runs failed on our side and they are half or more', () => {
    assert.equal(shouldAlert({ total: 8, ourSideFailures: 5 }), true);
    assert.equal(shouldAlert({ total: 10, ourSideFailures: 5 }), true);
  });

  it('stays quiet for a few failures or a busy hour with a low share', () => {
    assert.equal(shouldAlert({ total: 4, ourSideFailures: 4 }), false);
    assert.equal(shouldAlert({ total: 40, ourSideFailures: 6 }), false);
    assert.equal(shouldAlert({ total: 0, ourSideFailures: 0 }), false);
  });
});

describe('daily volume alert', () => {
  it('fires at 80% of the cap', () => {
    assert.equal(shouldAlertVolume(239, 300), false);
    assert.equal(shouldAlertVolume(240, 300), true);
    assert.equal(shouldAlertVolume(300, 300), true);
  });
});
