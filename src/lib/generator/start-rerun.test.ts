import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { scheduledStart } from './start-rerun';
import { RUN_LEASE_MS } from './run-timing';

describe('re-run lease start', () => {
  const now = Date.parse('2026-12-20T03:06:27Z');

  it('starts an undelayed run now', () => {
    assert.equal(scheduledStart(undefined, now).getTime(), now);
    assert.equal(scheduledStart(0, now).getTime(), now);
  });

  it('starts a delayed run when QStash delivers it', () => {
    assert.equal(scheduledStart(880, now).getTime(), now + 880_000);
  });

  // The 45th job of a bulk re-run waits 44 × 20 s. The lost-dispatch watchdog
  // fails queued jobs whose updated_at is older than the lease, so the lease
  // must count from the scheduled start, or that job is failed before it runs.
  it('keeps the last job of a full bulk batch alive until it is due', () => {
    const delay = 49 * 20;
    const watchdogCutoffAtDelivery = now + delay * 1000 - RUN_LEASE_MS;
    assert.ok(scheduledStart(delay, now).getTime() > watchdogCutoffAtDelivery);
  });

  it('ignores a negative delay', () => {
    assert.equal(scheduledStart(-5, now).getTime(), now);
  });
});
