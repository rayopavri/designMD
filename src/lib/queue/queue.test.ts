import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assertInternalTaskAuth, canUseInlineDispatch, signedForPath } from './index';

const productionEnvironment = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://localhost:5432/uiuxskills_test',
  CRON_SECRET: 'cron-secret-for-queue-tests',
  UPSTASH_REDIS_REST_URL: 'https://redis.example.test',
  UPSTASH_REDIS_REST_TOKEN: 'redis-token-for-queue-tests',
  RATE_LIMIT_SECRET: 'rate-limit-secret-for-queue-tests-123456',
  QSTASH_TOKEN: 'qstash-token-for-queue-tests',
  QSTASH_CURRENT_SIGNING_KEY: 'current-signing-key-for-queue-tests',
  QSTASH_NEXT_SIGNING_KEY: 'next-signing-key-for-queue-tests',
  INLINE_TASKS: 'false',
  INTERNAL_TASK_TOKEN: 'internal-token-for-queue-tests',
};

function runWithEnvironment(
  source: string,
  overrides: Record<string, string | undefined> = {},
) {
  const childEnv = {
    ...process.env,
    ...productionEnvironment,
    ...overrides,
  } as NodeJS.ProcessEnv;
  for (const [name, value] of Object.entries(childEnv)) {
    if (value === undefined) delete childEnv[name];
  }

  // The package is CommonJS, so tsx hands a dynamic import of a .ts file back
  // with its named exports wrapped under `default`. Unwrap it for the snippet.
  const prelude =
    'const importModule = async (path) => { const mod = await import(path); return mod.default ?? mod; };\n';

  return spawnSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '--eval', prelude + source],
    { cwd: process.cwd(), encoding: 'utf8', env: childEnv },
  );
}

describe('assertInternalTaskAuth', () => {
  it('allows inline dispatch only outside production', () => {
    assert.equal(canUseInlineDispatch('development', true), true);
    assert.equal(canUseInlineDispatch('test', true), true);
    assert.equal(canUseInlineDispatch('production', true), false);
    assert.equal(canUseInlineDispatch('production', false), false);
  });

  it('throws 401 when token is missing', () => {
    const req = new Request('https://example.com', {
      headers: {},
    });

    try {
      assertInternalTaskAuth(req);
      assert.fail('expected a Response to be thrown');
    } catch (err) {
      assert.ok(err instanceof Response);
      assert.equal((err as Response).status, 401);
    }
  });

  it('throws 401 when token is wrong', () => {
    const req = new Request('https://example.com', {
      headers: { 'x-internal-task-token': 'wrong-token' },
    });

    try {
      assertInternalTaskAuth(req);
      assert.fail('expected a Response to be thrown');
    } catch (err) {
      assert.ok(err instanceof Response);
      assert.equal((err as Response).status, 401);
    }
  });

  it('returns when token matches', () => {
    const req = new Request('https://example.com', {
      headers: { 'x-internal-task-token': 'test-internal-token-123' },
    });

    assert.doesNotThrow(() => assertInternalTaskAuth(req));
  });

  it('rejects production startup without QStash even when inline tasks are requested', () => {
    const result = runWithEnvironment("await import('./src/lib/env.ts')", {
      QSTASH_TOKEN: undefined,
      QSTASH_CURRENT_SIGNING_KEY: undefined,
      QSTASH_NEXT_SIGNING_KEY: undefined,
      INLINE_TASKS: 'true',
    });

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /QSTASH_TOKEN/);
  });

  it('rejects INLINE_TASKS=true in production even with QStash credentials', () => {
    const result = runWithEnvironment("await import('./src/lib/env.ts')", {
      INLINE_TASKS: 'true',
    });

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /INLINE_TASKS/);
  });

  it('accepts an explicit false INLINE_TASKS production setting', () => {
    const result = runWithEnvironment(`
      const { env } = await importModule('./src/lib/env.ts');
      process.exitCode = env.INLINE_TASKS === false ? 0 : 1;
    `);

    assert.equal(result.status, 0, result.stderr);
  });

  it('rejects the internal worker token in production', () => {
    const result = runWithEnvironment(`
      const { assertTaskAuth } = await importModule('./src/lib/queue/index.ts');
      const req = new Request('https://uiuxskills.com/api/internal/tasks/scrape-and-extract', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-internal-task-token': 'internal-token-for-queue-tests',
        },
        body: '{}',
      });
      try {
        await assertTaskAuth(req);
        process.exitCode = 1;
      } catch (error) {
        process.exitCode = error instanceof Response && error.status === 401 ? 0 : 2;
      }
    `);

    assert.equal(result.status, 0, result.stderr);
  });

  it('uses signature verification rather than the internal token in production', () => {
    const result = runWithEnvironment(`
      const { assertTaskAuth } = await importModule('./src/lib/queue/index.ts');
      const req = new Request('https://uiuxskills.com/api/internal/tasks/scrape-and-extract', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'upstash-signature': 'invalid-signature',
          'x-internal-task-token': 'internal-token-for-queue-tests',
        },
        body: '{}',
      });
      try {
        await assertTaskAuth(req);
        process.exitCode = 1;
      } catch (error) {
        process.exitCode = error instanceof Response && error.status === 401 ? 0 : 2;
      }
    `);

    assert.equal(result.status, 0, result.stderr);
  });
});

describe('signedForPath', () => {
  const jwt = (claims: unknown) =>
    `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
  const path = '/api/internal/tasks/author-design-md';

  it('accepts a signature made for this worker, on any host', () => {
    assert.equal(signedForPath(jwt({ sub: `https://uiuxskills.com${path}` }), path), true);
    assert.equal(signedForPath(jwt({ sub: `https://www.uiuxskills.com${path}/` }), path), true);
  });

  it('accepts a base URL that ended in a slash (double slash in the path)', () => {
    assert.equal(signedForPath(jwt({ sub: `https://design-md-chi.vercel.app/${path}` }), path), true);
  });

  it('rejects a signature made for another worker', () => {
    const other = 'https://uiuxskills.com/api/internal/tasks/generate-companion';
    assert.equal(signedForPath(jwt({ sub: other }), path), false);
  });

  it('rejects a missing or malformed subject', () => {
    assert.equal(signedForPath(jwt({}), path), false);
    assert.equal(signedForPath('not-a-jwt', path), false);
    assert.equal(signedForPath(jwt({ sub: 'not a url' }), path), false);
  });
});
