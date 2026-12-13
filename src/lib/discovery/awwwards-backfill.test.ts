import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BACKFILL_DAILY_LIMIT,
  BACKFILL_LOOKBACK_DAYS,
  isBeforeWindow,
  listingFailureStop,
  MAX_RUN_ATTEMPTS,
  scoreDecision,
  startOfUtcDay,
} from './awwwards-backfill';
import { BACKFILL_BLOCKED_STATUS, BACKFILL_ERROR_STATUS, backfillAlertEmail, backfillAlertFor } from './backfill-alert';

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

  it('counts the daily limit from midnight UTC, not the last 24 hours', () => {
    assert.equal(startOfUtcDay(new Date('2026-12-14T04:37:00Z')).toISOString(), '2026-12-14T00:00:00.000Z');
    assert.equal(startOfUtcDay(new Date('2026-12-13T23:59:59Z')).toISOString(), '2026-12-13T00:00:00.000Z');
    // A run at 08:41 on the 13th doesn't count against the 04:37 run on the 14th.
    assert.ok(new Date('2026-12-13T08:41:00Z') < startOfUtcDay(new Date('2026-12-14T04:37:00Z')));
  });
});

describe('awwwards listing failures', () => {
  it('ends the walk at a missing page or an empty later page, and calls a refusal blocked', () => {
    assert.equal(listingFailureStop('missing', 4), 'listing_end');
    assert.equal(listingFailureStop('no_content', 4), 'listing_end');
    assert.equal(listingFailureStop('no_content', 1), 'awwwards_blocked');
    assert.equal(listingFailureStop('refused', 4), 'awwwards_blocked');
  });

  it('gives a winner at most three generation runs', () => {
    assert.equal(MAX_RUN_ATTEMPTS, 3);
  });
});

describe('awwwards backfill alerts', () => {
  it('alerts on a failed run and on a missing editor', () => {
    assert.equal(backfillAlertFor('failed', 'ok'), 'failed');
    assert.equal(backfillAlertFor('no_editor', null), 'no_editor');
  });

  it('alerts only on the second blocked run in a row', () => {
    assert.equal(backfillAlertFor('blocked', 'ok'), null);
    assert.equal(backfillAlertFor('blocked', null), null);
    assert.equal(backfillAlertFor('blocked', BACKFILL_BLOCKED_STATUS), 'blocked_twice');
    assert.equal(backfillAlertFor('ok', BACKFILL_BLOCKED_STATUS), null);
  });

  it('does not call a failed run followed by a blocked one "blocked twice"', () => {
    assert.equal(backfillAlertFor('blocked', BACKFILL_ERROR_STATUS), null);
  });

  it('writes a readable email with the error type when given', () => {
    const failed = backfillAlertEmail('failed', 'diagnostic_error type=Error');
    assert.match(failed.subject, /backfill run failed/);
    assert.match(failed.text, /Error: diagnostic_error type=Error/);
    assert.doesNotMatch(backfillAlertEmail('failed').text, /Error:|null/);
    assert.match(backfillAlertEmail('blocked_twice').text, /two backfill runs in a row/i);
  });
});
