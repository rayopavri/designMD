import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { JOB_RETENTION_DAYS, isPruneTick, pruneCutoff } from './job-retention';

describe('job retention', () => {
  it('prunes once an hour, in the first five-minute tick', () => {
    assert.equal(isPruneTick(new Date('2026-12-11T10:00:00Z')), true);
    assert.equal(isPruneTick(new Date('2026-12-11T10:04:59Z')), true);
    assert.equal(isPruneTick(new Date('2026-12-11T10:05:00Z')), false);
  });

  it('keeps rows for the retention window', () => {
    const now = new Date('2026-12-11T00:00:00Z');
    const days = (now.getTime() - pruneCutoff(now).getTime()) / 86_400_000;
    assert.equal(days, JOB_RETENTION_DAYS);
    assert.ok(JOB_RETENTION_DAYS >= 30, 'longer than the 30-day anonymous claim window');
  });
});
