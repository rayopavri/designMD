import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { settleQuota, type SettleDeps } from './settle';

function deps(failWith?: Error) {
  const log: string[] = [];
  const d: SettleDeps = {
    linkFreeRun: async (jobId) => {
      if (failWith) throw failWith;
      log.push(`link:${jobId}`);
    },
    releaseFreeRun: async () => {
      log.push('release');
    },
    refundSignedInRun: async (userId) => {
      log.push(`refund:${userId}`);
    },
    releaseDailyRun: async () => {
      log.push('daily');
    },
    onError: (what) => log.push(`error:${what}`),
  };
  return { d, log };
}

describe('settleQuota', () => {
  it('links the free run to the job that started', async () => {
    const { d, log } = deps();
    await settleQuota({ freeRunClaimed: true, countedRunFor: null, dailyRunCounted: false }, 'job-1', d);
    assert.deepEqual(log, ['link:job-1']);
  });

  it('releases the free run when no job started', async () => {
    const { d, log } = deps();
    await settleQuota({ freeRunClaimed: true, countedRunFor: null, dailyRunCounted: false }, null, d);
    assert.deepEqual(log, ['release']);
  });

  it('keeps a signed-in run that started', async () => {
    const { d, log } = deps();
    await settleQuota({ freeRunClaimed: false, countedRunFor: 'u1', dailyRunCounted: false }, 'job-1', d);
    assert.deepEqual(log, []);
  });

  it('refunds a signed-in run when the start failed', async () => {
    const { d, log } = deps();
    await settleQuota({ freeRunClaimed: false, countedRunFor: 'u1', dailyRunCounted: false }, null, d);
    assert.deepEqual(log, ['refund:u1']);
  });

  it('touches nothing when the gate took nothing', async () => {
    const { d, log } = deps();
    await settleQuota({ freeRunClaimed: false, countedRunFor: null, dailyRunCounted: false }, null, d);
    assert.deepEqual(log, []);
  });

  it('gives back the daily count only when no job started', async () => {
    const started = deps();
    await settleQuota({ freeRunClaimed: false, countedRunFor: 'u1', dailyRunCounted: true }, 'job-1', started.d);
    assert.deepEqual(started.log, []);
    const failed = deps();
    await settleQuota({ freeRunClaimed: false, countedRunFor: 'u1', dailyRunCounted: true }, null, failed.d);
    assert.deepEqual(failed.log, ['refund:u1', 'daily']);
  });

  it('reports bookkeeping errors instead of throwing', async () => {
    const { d, log } = deps(new Error('redis down'));
    await settleQuota({ freeRunClaimed: true, countedRunFor: null, dailyRunCounted: false }, 'job-1', d);
    assert.deepEqual(log, ['error:free-run bookkeeping']);
  });
});
