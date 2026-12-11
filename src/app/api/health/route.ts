/**
 * GET /api/health — liveness: answers "ok" without touching anything.
 *
 * GET /api/health?deep=1 with `Authorization: Bearer <CRON_SECRET>` — checks
 * what the site depends on and answers 503 if any check fails, so an uptime
 * monitor can alert on it:
 *   - database: SELECT 1
 *   - redis: PING (rate limits and the daily cap)
 *   - firebase: the admin SDK initialises (what every sign-in needs; the
 *     August 2026 outage was this failing silently)
 *   - keys: production keys that are missing (names only, never values)
 * The detailed answer is only given with the secret.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { sql } from 'drizzle-orm';
import { env } from '@/lib/env';
import { missingProductionKeys } from '@/lib/env-check';
import { isCronAuthorized } from '@/lib/security/cron-auth';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Check = { ok: boolean; detail?: string };

function withTimeout<T>(p: Promise<T>, ms = 3000): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms)),
  ]);
}

async function check(run: () => Promise<unknown>): Promise<Check> {
  try {
    await withTimeout(Promise.resolve().then(run));
    return { ok: true };
  } catch (err) {
    return { ok: false, detail: safeDiagnosticErrorDetail(err) };
  }
}

export async function GET(req: NextRequest) {
  const deep = req.nextUrl.searchParams.get('deep') === '1';
  if (!deep) {
    return NextResponse.json({ status: 'ok', time: new Date().toISOString() });
  }
  const authorized = isCronAuthorized(req, {
    cronSecret: env.CRON_SECRET,
    nodeEnv: env.NODE_ENV,
    internalTaskToken: env.INTERNAL_TASK_TOKEN,
    allowInternalDevFallback: true,
  });
  if (!authorized) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const [database, redis, firebase] = await Promise.all([
    check(async () => {
      const { db } = await import('@/lib/db/client');
      await db.execute(sql`SELECT 1`);
    }),
    check(async () => {
      if (!env.UPSTASH_REDIS_REST_URL || !env.UPSTASH_REDIS_REST_TOKEN) throw new Error('not configured');
      const { Redis } = await import('@upstash/redis');
      await new Redis({ url: env.UPSTASH_REDIS_REST_URL, token: env.UPSTASH_REDIS_REST_TOKEN }).ping();
    }),
    check(async () => {
      const { adminAuth } = await import('@/lib/auth/firebase-admin');
      adminAuth();
    }),
  ]);
  const missing = missingProductionKeys(env);
  const keys: Check = missing.length === 0 ? { ok: true } : { ok: false, detail: missing.map((m) => m.key).join(', ') };

  const checks = { database, redis, firebase, keys };
  const ok = Object.values(checks).every((c) => c.ok);
  return NextResponse.json(
    {
      status: ok ? 'ok' : 'degraded',
      time: new Date().toISOString(),
      checks,
      generation: { paused: env.GENERATION_DISABLED, dailyCap: env.GENERATION_DAILY_CAP },
    },
    { status: ok ? 200 : 503 },
  );
}
