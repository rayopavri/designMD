/**
 * Rate-limit gate for `/api/generate`.
 *
 * Three tiers, persisted in Upstash Redis:
 *   - anonymous  → one free generation per client IP (UX nudge to sign in),
 *                  plus a hard ceiling of 3 generations per hour keyed by client
 *                  IP (sliding window). The 3/hour ceiling is the real abuse gate
 *                  — it cannot be reset by the client. The one-free-generation
 *                  gate is *peeked* here and only *consumed*
 *                  (markFreeGenerationUsed) once a job is actually created, so a
 *                  400/409 doesn't burn it.
 *   - signed-in  → 10 generations per hour (sliding window), keyed by userId
 *   - editor     → unlimited (rate limit not applied)
 *
 * Why IP, not the __anon_id cookie: the cookie is minted fresh whenever it is
 * absent (see getOrCreateAnonToken), so keying the limit on it let an attacker
 * reset the counter every request simply by not sending the cookie — unlimited
 * anonymous generations, each burning a Firecrawl + Gemini + Claude call. On
 * Vercel `x-forwarded-for` is platform-controlled, so IP is a trustworthy key.
 *
 * Local development can run without Upstash. Production returns a controlled
 * unavailable result when Redis is missing or unreachable, preventing costly
 * generations from becoming unmetered.
 *
 * Upstash free tier: 10,000 commands/day — easily covers thousands of
 * generation attempts (each check is 1-2 commands).
 */
import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';
import { env } from '@/lib/env';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';
import { getClientIp } from './ip';
import { redisRateLimitConfiguration } from './config';

export interface RateLimitResult {
  ok: boolean;
  /** Seconds until the next request is allowed (0 when ok). */
  retryAfter: number;
  /** Total requests allowed in the current window. */
  limit: number;
  /** Requests remaining in the current window. */
  remaining: number;
  /** Which tier applied — useful for debug / 429 response. */
  tier: 'anonymous' | 'signed-in' | 'editor' | 'disabled' | 'unavailable';
  unavailable?: true;
}

let _redis: Redis | null = null;
let _signedInLimiter: Ratelimit | null = null;
let _anonIpLimiter: Ratelimit | null = null;
let _warnedDisabled = false;

function client(): Redis | null {
  if (!env.UPSTASH_REDIS_REST_URL || !env.UPSTASH_REDIS_REST_TOKEN) return null;
  if (_redis) return _redis;
  _redis = new Redis({
    url: env.UPSTASH_REDIS_REST_URL!,
    token: env.UPSTASH_REDIS_REST_TOKEN!,
  });
  return _redis;
}

// ─── Anonymous one-free-generation gate ──────────────────────────────────
// A single free generation per client IP, tracked by a plain Redis key (not a
// sliding window) so it acts as a one-time UX gate that prompts sign-in after
// the first run. Keyed on IP rather than the __anon_id cookie: the cookie is
// re-minted whenever absent, so a cookie key could be reset every request. The
// 30-day TTL keeps the "you've used your free run" state around roughly as long
// as the anon cookie would have lived.
const ANON_FREE_PREFIX = 'rl:generate:anon-free';
const ANON_FREE_TTL_SECONDS = 30 * 24 * 60 * 60;

function anonFreeKey(req: Request): string {
  return `${ANON_FREE_PREFIX}:ip:${getClientIp(req)}`;
}

/**
 * Peek whether this client has already used its one free generation.
 * Non-consuming. Returns false (allow) when Redis isn't configured.
 */
export async function hasUsedFreeGeneration(req: Request): Promise<boolean> {
  const redis = client();
  if (!redis) return false;
  const used = await redis.get(anonFreeKey(req));
  return used != null;
}

/**
 * Consume this client's one free generation. Call only after a job has
 * actually been created, so a validation 400 / dedupe 409 doesn't burn it.
 * SET NX so concurrent first-requests don't double-count.
 */
export async function markFreeGenerationUsed(req: Request): Promise<void> {
  const redis = client();
  if (!redis) return;
  await redis.set(anonFreeKey(req), Date.now(), {
    nx: true,
    ex: ANON_FREE_TTL_SECONDS,
  });
}

// The free run is consumed when the job is created (so two quick requests
// can't both get one), and remembered against that job. If the job later
// fails, the browser that started it sees the failure while polling and the
// run is handed back: a failure on our side or a site that blocks us should
// not cost the visitor their one free try.
const ANON_FREE_JOB_PREFIX = 'rl:generate:anon-free-job';
const ANON_FREE_JOB_TTL_SECONDS = 24 * 60 * 60;

/** Consume the free run for this client and remember which job used it. */
export async function markFreeGenerationUsedForJob(req: Request, jobId: string): Promise<void> {
  const redis = client();
  if (!redis) return;
  const key = anonFreeKey(req);
  const claimed = await redis.set(key, Date.now(), { nx: true, ex: ANON_FREE_TTL_SECONDS });
  // Only the request that actually claimed the free run can earn it back.
  if (claimed) {
    await redis.set(`${ANON_FREE_JOB_PREFIX}:${jobId}`, key, { ex: ANON_FREE_JOB_TTL_SECONDS });
  }
}

/**
 * Give the free run back when the job that used it failed. Safe to call on
 * every poll of a failed job: the job link is deleted on first use.
 */
export async function refundFreeGenerationForJob(jobId: string): Promise<boolean> {
  const redis = client();
  if (!redis) return false;
  const linkKey = `${ANON_FREE_JOB_PREFIX}:${jobId}`;
  const freeKey = await redis.getdel<string>(linkKey);
  if (!freeKey) return false;
  await redis.del(freeKey);
  return true;
}

function signedInLimiter(): Ratelimit | null {
  const redis = client();
  if (!redis) return null;
  if (_signedInLimiter) return _signedInLimiter;
  _signedInLimiter = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(10, '1 h'),
    analytics: true,
    prefix: 'rl:generate:user',
  });
  return _signedInLimiter;
}

// Hard ceiling for anonymous traffic — 3 generations per hour per client IP.
// This is the enforcement layer that can't be reset by the client (unlike the
// __anon_id cookie). The one-free-generation gate sits on top as a UX nudge.
function anonIpLimiter(): Ratelimit | null {
  const redis = client();
  if (!redis) return null;
  if (_anonIpLimiter) return _anonIpLimiter;
  _anonIpLimiter = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(3, '1 h'),
    analytics: true,
    prefix: 'rl:generate:anon-ip',
  });
  return _anonIpLimiter;
}

export interface RateLimitInput {
  req: Request;
  userId: string | null;
  isEditor: boolean;
  /** The visitor's __anon_id cookie value (null for signed-in users). Retained
   * for attribution/claiming; the rate-limit gates key on client IP, not this. */
  anonToken: string | null;
}

export async function rateLimitGenerate(input: RateLimitInput): Promise<RateLimitResult> {
  // Editors are unmetered — they do curation work that may involve many
  // generations.
  if (input.isEditor) {
    return { ok: true, retryAfter: 0, limit: Infinity, remaining: Infinity, tier: 'editor' };
  }

  const configuration = redisRateLimitConfiguration({
    nodeEnv: env.NODE_ENV,
    redisUrl: env.UPSTASH_REDIS_REST_URL,
    redisToken: env.UPSTASH_REDIS_REST_TOKEN,
  });
  if (configuration === 'unavailable') {
    return { ok: false, retryAfter: 0, limit: 0, remaining: 0, tier: 'unavailable', unavailable: true };
  }
  if (configuration === 'disabled') {
    if (!_warnedDisabled) {
      console.warn(
        '[rate-limit] UPSTASH_REDIS_REST_URL/TOKEN not set — rate limiting disabled locally.',
      );
      _warnedDisabled = true;
    }
    return { ok: true, retryAfter: 0, limit: Infinity, remaining: Infinity, tier: 'disabled' };
  }

  try {
    if (input.userId) {
      const limiter = signedInLimiter();
      if (!limiter) {
        return env.NODE_ENV === 'production'
          ? { ok: false, retryAfter: 0, limit: 0, remaining: 0, tier: 'unavailable', unavailable: true }
          : { ok: true, retryAfter: 0, limit: Infinity, remaining: Infinity, tier: 'disabled' };
      }
      const r = await limiter.limit(input.userId);
      return {
        ok: r.success,
        retryAfter: r.success ? 0 : Math.max(0, Math.ceil((r.reset - Date.now()) / 1000)),
        limit: r.limit,
        remaining: r.remaining,
        tier: 'signed-in',
      };
    }

    // Anonymous: check the one free run FIRST (a peek, nothing consumed), so
    // a visitor who already used it always hears that, and their own retries
    // never spend the network-wide ceiling below or trigger its message.
    // The route consumes the free run (markFreeGenerationUsedForJob) only
    // once a job is created.
    if (await hasUsedFreeGeneration(input.req)) {
      return { ok: false, retryAfter: 0, limit: 1, remaining: 0, tier: 'anonymous' };
    }

    // Then the hard per-IP ceiling (3/hour), shared by everyone behind the
    // same address. This is the real abuse gate: the client can't reset it.
    // slidingWindow.limit() consumes, so it runs only on the anonymous path.
    const ipLimiter = anonIpLimiter();
    if (!ipLimiter) {
      return env.NODE_ENV === 'production'
        ? { ok: false, retryAfter: 0, limit: 0, remaining: 0, tier: 'unavailable', unavailable: true }
        : { ok: true, retryAfter: 0, limit: Infinity, remaining: Infinity, tier: 'disabled' };
    }
    const r = await ipLimiter.limit(`ip:${getClientIp(input.req)}`);
    return {
      ok: r.success,
      retryAfter: r.success ? 0 : Math.max(0, Math.ceil((r.reset - Date.now()) / 1000)),
      limit: r.success ? 1 : r.limit,
      remaining: r.success ? 1 : r.remaining,
      tier: 'anonymous',
    };
  } catch (error) {
    console.error('[rate-limit] limiter failed:', safeDiagnosticErrorDetail(error));
    return env.NODE_ENV === 'production'
      ? { ok: false, retryAfter: 0, limit: 0, remaining: 0, tier: 'unavailable', unavailable: true }
      : { ok: true, retryAfter: 0, limit: Infinity, remaining: Infinity, tier: 'disabled' };
  }
}
