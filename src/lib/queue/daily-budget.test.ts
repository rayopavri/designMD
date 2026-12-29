import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MESSAGES_PER_RUN, bulkRunSlots } from './daily-budget';

describe('bulk re-run message budget', () => {
  it('leaves messages for visitors and the daily crons', () => {
    const slots = bulkRunSlots(0, 1000);
    assert.equal(slots, 140);
    assert.ok(1000 - slots * MESSAGES_PER_RUN >= 300);
  });

  it('counts runs already started today', () => {
    assert.equal(bulkRunSlots(100, 1000), 40);
  });

  // 2026-12-20: batches of 50 were accepted until about 300 runs had spent the
  // whole quota, and every dispatch then failed until midnight UTC.
  it('stops repeated batches of 50 before the quota is spent', () => {
    let runs = 0;
    for (let batch = 0; batch < 7; batch += 1) runs += Math.min(50, bulkRunSlots(runs, 1000));
    assert.equal(runs, 140);
    assert.equal(bulkRunSlots(runs, 1000), 0);
  });

  it('is never negative', () => {
    assert.equal(bulkRunSlots(500, 1000), 0);
  });

  it('grows with a larger plan', () => {
    assert.equal(bulkRunSlots(0, 10_000), 1400);
  });
});
