import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  __setDailyCapForTests,
  __setRateLimitBackendForTests,
  releaseDailyRun,
  linkFreeGenerationToJob,
  rateLimitGenerate,
  refundFreeGenerationForJob,
  refundSignedInRun,
  releaseFreeGeneration,
} from './index';

/** In-memory stand-ins for Upstash: a key/value store and counting limiters. */
function fakeRedis() {
  const store = new Map<string, unknown>();
  return {
    store,
    async set(key: string, value: unknown, opts?: { nx?: boolean }) {
      if (opts?.nx && store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    },
    async del(...keys: string[]) {
      let n = 0;
      for (const k of keys) if (store.delete(k)) n += 1;
      return n;
    },
    async get(key: string) {
      return store.get(key) ?? null;
    },
    async incr(key: string) {
      const n = Number(store.get(key) ?? 0) + 1;
      store.set(key, n);
      return n;
    },
    async decr(key: string) {
      const n = Number(store.get(key) ?? 0) - 1;
      store.set(key, n);
      return n;
    },
    async expire() {
      return 1;
    },
    async getdel(key: string) {
      const v = store.get(key) ?? null;
      store.delete(key);
      return v;
    },
  };
}

function fakeLimiter(max: number) {
  const used = new Map<string, number>();
  return {
    used,
    async limit(id: string, opts?: { rate?: number }) {
      const rate = opts?.rate ?? 1;
      const n = used.get(id) ?? 0;
      if (rate > 0 && n + rate > max) {
        return { success: false, limit: max, remaining: 0, reset: Date.now() + 60_000, pending: Promise.resolve() };
      }
      used.set(id, n + rate);
      return { success: true, limit: max, remaining: max - n - rate, reset: Date.now() + 3_600_000, pending: Promise.resolve() };
    },
  };
}

const req = (ip = '203.0.113.7') => new Request('https://example.test/api/generate', { headers: { 'x-forwarded-for': ip } });

let redis: ReturnType<typeof fakeRedis>;
let signedIn: ReturnType<typeof fakeLimiter>;
let anonIp: ReturnType<typeof fakeLimiter>;

beforeEach(() => {
  redis = fakeRedis();
  signedIn = fakeLimiter(10);
  anonIp = fakeLimiter(3);
  // Only the methods the module calls are faked.
  __setRateLimitBackendForTests({ redis, signedIn, anonIp } as never);
});
afterEach(() => {
  __setRateLimitBackendForTests(null);
  __setDailyCapForTests(null);
});

const freeRunKeys = () => [...redis.store.keys()].filter((k) => k.includes('anon-free'));

describe('anonymous free run', () => {
  it('goes to exactly one of several requests sent at once', async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () => rateLimitGenerate({ req: req(), userId: null, isEditor: false, anonToken: 'a' })),
    );
    assert.equal(results.filter((r) => r.ok).length, 1);
    assert.equal(results.filter((r) => r.freeRunClaimed).length, 1);
  });

  it('is given back when the network-wide ceiling refuses', async () => {
    anonIp.used.set('ip:203.0.113.7', 3);
    const r = await rateLimitGenerate({ req: req(), userId: null, isEditor: false, anonToken: 'a' });
    assert.equal(r.ok, false);
    assert.equal(freeRunKeys().length, 0, 'free run released');
  });

  it('can be released when no job was created', async () => {
    await rateLimitGenerate({ req: req(), userId: null, isEditor: false, anonToken: 'a' });
    await releaseFreeGeneration(req());
    const again = await rateLimitGenerate({ req: req(), userId: null, isEditor: false, anonToken: 'a' });
    assert.equal(again.ok, true);
  });

  it('is refunded once when its job fails', async () => {
    await rateLimitGenerate({ req: req(), userId: null, isEditor: false, anonToken: 'a' });
    await linkFreeGenerationToJob(req(), 'job-1');
    assert.equal(await refundFreeGenerationForJob('job-1'), true);
    assert.equal(await refundFreeGenerationForJob('job-1'), false, 'second poll refunds nothing');
    const again = await rateLimitGenerate({ req: req(), userId: null, isEditor: false, anonToken: 'a' });
    assert.equal(again.ok, true);
  });
});

describe('signed-in hourly runs', () => {
  it('counts a run and marks it refundable', async () => {
    const r = await rateLimitGenerate({ req: req(), userId: 'u1', isEditor: false, anonToken: null });
    assert.equal(r.ok, true);
    assert.equal(r.signedInRunCounted, true);
    assert.equal(signedIn.used.get('u1'), 1);
  });

  it('gives the run back when the start failed', async () => {
    signedIn.used.set('u1', 9);
    await rateLimitGenerate({ req: req(), userId: 'u1', isEditor: false, anonToken: null });
    assert.equal((await rateLimitGenerate({ req: req(), userId: 'u1', isEditor: false, anonToken: null })).ok, false);
    await refundSignedInRun('u1');
    assert.equal((await rateLimitGenerate({ req: req(), userId: 'u1', isEditor: false, anonToken: null })).ok, true);
  });

  it('does not mark a refused request as counted', async () => {
    signedIn.used.set('u1', 10);
    const r = await rateLimitGenerate({ req: req(), userId: 'u1', isEditor: false, anonToken: null });
    assert.equal(r.ok, false);
    assert.equal(r.signedInRunCounted, undefined);
  });

  it('leaves editors unmetered', async () => {
    const r = await rateLimitGenerate({ req: req(), userId: 'e', isEditor: true, anonToken: null });
    assert.equal(r.tier, 'editor');
    assert.equal(signedIn.used.size, 0);
  });
});

describe('site-wide daily cap', () => {
  it('refuses once the cap is used and gives back the visitor allowance', async () => {
    __setDailyCapForTests(2);
    assert.equal((await rateLimitGenerate({ req: req(), userId: 'u1', isEditor: false, anonToken: null })).ok, true);
    assert.equal((await rateLimitGenerate({ req: req(), userId: 'u2', isEditor: false, anonToken: null })).ok, true);
    const third = await rateLimitGenerate({ req: req(), userId: 'u3', isEditor: false, anonToken: null });
    assert.equal(third.ok, false);
    assert.equal(third.closed, 'daily_cap');
    assert.equal(signedIn.used.get('u3'), 0, "u3's hourly run given back");
    const anon = await rateLimitGenerate({ req: req('198.51.100.1'), userId: null, isEditor: false, anonToken: 'a' });
    assert.equal(anon.closed, 'daily_cap');
    assert.equal(freeRunKeys().length, 0, 'free run given back');
  });

  it('frees a slot when a counted run never started', async () => {
    __setDailyCapForTests(1);
    const first = await rateLimitGenerate({ req: req(), userId: 'u1', isEditor: false, anonToken: null });
    assert.equal(first.dailyRunCounted, true);
    await releaseDailyRun();
    assert.equal((await rateLimitGenerate({ req: req(), userId: 'u2', isEditor: false, anonToken: null })).ok, true);
  });

  it('lets anonymous runs use at most half the cap, leaving room for accounts', async () => {
    __setDailyCapForTests(4);
    assert.equal((await rateLimitGenerate({ req: req('198.51.100.1'), userId: null, isEditor: false, anonToken: 'a' })).ok, true);
    assert.equal((await rateLimitGenerate({ req: req('198.51.100.2'), userId: null, isEditor: false, anonToken: 'b' })).ok, true);
    const third = await rateLimitGenerate({ req: req('198.51.100.3'), userId: null, isEditor: false, anonToken: 'c' });
    assert.equal(third.closed, 'daily_cap');
    assert.ok(!freeRunKeys().some((k) => k.includes('198.51.100.3')), 'refused visitor keeps their free run');
    assert.equal((await rateLimitGenerate({ req: req(), userId: 'u1', isEditor: false, anonToken: null })).ok, true);
    assert.equal((await rateLimitGenerate({ req: req(), userId: 'u2', isEditor: false, anonToken: null })).ok, true);
  });

  it('does not limit editors', async () => {
    __setDailyCapForTests(1);
    await rateLimitGenerate({ req: req(), userId: 'u1', isEditor: false, anonToken: null });
    assert.equal((await rateLimitGenerate({ req: req(), userId: 'e', isEditor: true, anonToken: null })).ok, true);
  });
});
