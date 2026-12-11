/**
 * Every privileged route handler must check who is calling before it does
 * anything else. Table-driven over the route files on disk, so a new admin,
 * internal or cron route is covered the moment it is added.
 *
 * This reads the source rather than calling the handlers: Next's cookies()
 * and the QStash verifier need a real request scope. The rule it enforces is
 * simple and strict: in each exported HTTP handler, the first awaited call is
 * the guard (or, for cron routes, the guard runs before the first await).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const API_DIR = join(process.cwd(), 'src/app/api');
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return routeFiles(path);
    return name === 'route.ts' ? [path] : [];
  });
}

/** Source of each exported HTTP handler, keyed by method. */
function handlers(source: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = new RegExp(`export async function (${METHODS.join('|')})\\s*\\(`, 'g');
  const starts = [...source.matchAll(re)];
  starts.forEach((m, i) => {
    const end = i + 1 < starts.length ? starts[i + 1].index : source.length;
    out.set(m[1], source.slice(m.index, end));
  });
  return out;
}

/** The expression after the first `await` in a handler body. */
function firstAwait(body: string): string {
  const open = body.indexOf('{');
  const m = /\bawait\s+([\s\S]{0,80})/.exec(body.slice(open));
  return m ? m[1] : '';
}

const GROUPS: Array<{ dir: string; guard: RegExp; label: string }> = [
  { dir: 'admin', guard: /^requireEditor\(\)/, label: 'await requireEditor()' },
  { dir: 'internal', guard: /^readTaskRequest\(|^assertTaskAuth\(/, label: 'await readTaskRequest(...)' },
];

for (const group of GROUPS) {
  const files = routeFiles(join(API_DIR, group.dir));
  test(`${group.dir}: route files exist`, () => {
    assert.ok(files.length > 0);
  });
  for (const file of files) {
    const name = relative(API_DIR, file);
    const methods = handlers(readFileSync(file, 'utf8'));
    test(`${name}: every handler starts with ${group.label}`, () => {
      assert.ok(methods.size > 0, 'no exported HTTP handler found');
      for (const [method, body] of methods) {
        assert.match(firstAwait(body), group.guard, `${method} awaits something before its guard`);
      }
    });
  }
}

for (const file of routeFiles(join(API_DIR, 'cron'))) {
  const name = relative(API_DIR, file);
  test(`${name}: every handler checks CRON_SECRET before its first await`, () => {
    const methods = handlers(readFileSync(file, 'utf8'));
    assert.ok(methods.size > 0, 'no exported HTTP handler found');
    for (const [method, body] of methods) {
      const guard = body.indexOf('isCronAuthorized(');
      const awaitAt = body.search(/\bawait\b/);
      assert.ok(guard > 0, `${method} never calls isCronAuthorized`);
      assert.ok(awaitAt === -1 || guard < awaitAt, `${method} awaits before checking CRON_SECRET`);
    }
  });
}
