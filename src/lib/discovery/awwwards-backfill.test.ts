import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BACKFILL_DAILY_LIMIT, BACKFILL_LOOKBACK_DAYS, isBeforeWindow, scoreDecision } from './awwwards-backfill';

describe('awwwards backfill decisions', () => {
  it('starts 7.40 and above, records anything lower as below the bar', () => {
    assert.equal(scoreDecision(7.4), 'start');
    assert.equal(scoreDecision(8.12), 'start');
    assert.equal(scoreDecision(7.39), 'below_min');
    assert.equal(scoreDecision(7.33), 'below_min');
  });

  it('stops at winners older than one year', () => {
    const now = new Date('2026-12-13T12:00:00Z');
    const daysAgo = (d: number) => ({ awardedAt: new Date(now.getTime() - d * 24 * 60 * 60 * 1000) });
    assert.equal(BACKFILL_LOOKBACK_DAYS, 365);
    assert.equal(isBeforeWindow(daysAgo(364), now), false);
    assert.equal(isBeforeWindow(daysAgo(366), now), true);
    assert.equal(isBeforeWindow({ awardedAt: null }, now), false);
  });

  it('starts no more than 10 generations a day', () => {
    assert.equal(BACKFILL_DAILY_LIMIT, 10);
  });
});
