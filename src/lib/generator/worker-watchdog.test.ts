import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { runWithWatchdog, type WatchdogDeps } from './worker-watchdog';

function fakeDeps(rows: { batchId: string | null }[]) {
  const calls = { marked: [] as string[], dispatched: 0 };
  const deps: WatchdogDeps = {
    markWatchdogFailed: async (jobId) => {
      calls.marked.push(jobId);
      return rows;
    },
    dispatch: async () => {
      calls.dispatched += 1;
    },
  };
  return { deps, calls };
}

// Outlives the 10ms watchdog (a ref'd timer keeps the test process alive).
const hang = () => new Promise((r) => setTimeout(r, 100));
const quiet = <T>(fn: () => Promise<T>) => {
  const { error, warn } = console;
  console.error = () => {};
  console.warn = () => {};
  return fn().finally(() => {
    console.error = error;
    console.warn = warn;
  });
};

describe('runWithWatchdog', () => {
  it('returns ok and touches nothing when the work finishes', async () => {
    const { deps, calls } = fakeDeps([{ batchId: 'b' }]);
    const out = await runWithWatchdog({ tag: 't', jobId: 'j', work: async () => {}, deps });
    assert.deepEqual(out, { ok: true });
    assert.equal(calls.marked.length, 0);
  });

  it('does not mark the job when the work fails on its own', async () => {
    const { deps, calls } = fakeDeps([{ batchId: 'b' }]);
    const out = await quiet(() =>
      runWithWatchdog({
        tag: 't',
        jobId: 'j',
        work: async () => {
          throw new Error('boom');
        },
        deps,
      }),
    );
    assert.deepEqual(out, { ok: false, watchdogFired: false });
    assert.equal(calls.marked.length, 0);
    assert.equal(calls.dispatched, 0);
  });

  it('marks a hung batch job failed and refills the batch', async () => {
    const { deps, calls } = fakeDeps([{ batchId: 'b' }]);
    const out = await quiet(() =>
      runWithWatchdog({ tag: 't', jobId: 'j1', work: hang, watchdogMs: 10, deps }),
    );
    assert.deepEqual(out, { ok: false, watchdogFired: true });
    assert.deepEqual(calls.marked, ['j1']);
    assert.equal(calls.dispatched, 1);
  });

  it('does not dispatch for a single (non-batch) job', async () => {
    const { deps, calls } = fakeDeps([{ batchId: null }]);
    await quiet(() => runWithWatchdog({ tag: 't', jobId: 'j', work: hang, watchdogMs: 10, deps }));
    assert.equal(calls.marked.length, 1);
    assert.equal(calls.dispatched, 0);
  });

  it('does not dispatch when the job had already ended', async () => {
    const { deps, calls } = fakeDeps([]);
    await quiet(() => runWithWatchdog({ tag: 't', jobId: 'j', work: hang, watchdogMs: 10, deps }));
    assert.equal(calls.dispatched, 0);
  });
});
