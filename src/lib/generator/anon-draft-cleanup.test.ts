import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ANON_DRAFT_RETENTION_DAYS, anonDraftCutoff } from './anon-draft-cleanup';
import { JOB_RETENTION_DAYS } from './job-retention';

describe('anonymous draft cleanup', () => {
  it('archives drafts once the 30-day claim window has passed', () => {
    const now = new Date('2026-12-19T00:00:00Z');
    const days = (now.getTime() - anonDraftCutoff(now).getTime()) / 86_400_000;
    assert.equal(days, ANON_DRAFT_RETENTION_DAYS);
    assert.equal(ANON_DRAFT_RETENTION_DAYS, 30);
  });

  it('keeps job rows (which carry the claim token) at least as long as drafts', () => {
    assert.ok(JOB_RETENTION_DAYS >= ANON_DRAFT_RETENTION_DAYS);
  });
});
