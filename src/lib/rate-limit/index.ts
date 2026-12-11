/**
 * Rate-limit gate for `/api/generate`.
 *
 * Three tiers, persisted in Upstash Redis:
 *   - anonymous  → one free generation per client IP (UX nudge to sign in),
 *                  plus a hard ceiling of 3 generations per hour keyed by client
 *                  IP (sliding window). The 3/hour ceiling is the real abuse gate
 *                  — it cannot be reset by the client. The free run is claimed
 *                  atomically here, only when a job is about to be created (the
 *                  route checks input and duplicates first, so a 400/409 doesn't
 *                  burn it), and given back if no job is created.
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
import {
  ANON_NETWORK_RUNS_PER_HOUR,
  SIGNED_IN_RUNS_PER_HOUR,
  redisRateLimitConfiguration,
  type RateLimitConfiguration,
} from './config';

export interface RateLimitResult {
  ok: boolean;
  /** Seconds until the next request is allowed (0 when ok). */
  retryAfter: number;
  /** Total requests allowed in the current window. */
  limit: number;
  /** Requests remaining in the current window. */
  remaining: number;
  /** Which tier applied — useful for debug / 429 response. */
  tier: 'anonymous' | 'signed-in' | 'editor' | 'disabled' | 'unavailable' | 'closed';
  unavailable?: true;
  /**
   * Generation is closed for everyone: paused with GENERATION_DISABLED, or
   * the site-wide daily cap is used up.
   */
  closed?: 'paused' | 'daily_cap';
  /**
   * The anonymous free run was claimed by this request. The caller must link
   * it to the job it creates (linkFreeGenerationToJob) or give it back
   * (releaseFreeGeneration) if no job is created.
   */
  freeRunClaimed?: true;
  /**
   * A signed-in user's hourly run was counted by this request. If no job ends
   * up started, the caller gives it back with refundSignedInRun.
   */
  signedInRunCounted?: true;
  /** Counted against the site-wide daily cap: give back with releaseDailyRun. */
  dailyRunCounted?: true;
}

/** The pieces of Redis this module uses — swapped for fakes in tests. */
type RedisLike = Pick<Redis, 'set' | 'del' | 'getdel' | 'incr' | 'decr' | 'expire' | 'get'>;
type LimiterLike = Pick<Ratelimit, 'limit'>;
let _testBackend: { redis: RedisLike; signedIn: LimiterLike; anonIp: LimiterLike } | null = null;

/** Tests only: run the real gate logic against in-memory fakes. */
export function __setRateLimitBackendForTests(backend: typeof _testBackend): void {
  _testBackend = backend;
}

let _redis: Redis | null = null;
let _signedInLimiter: Ratelimit | null = null;
let _anonIpLimiter: Ratelimit | null = null;
let _warnedDisabled = false;

function client(): RedisLike | null {
  if (_testBackend) return _testBackend.redis;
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
 * Claim this client's one free generation, atomically (SET NX): of several
 * requests sent at once, exactly one gets it. Returns true when claimed, and
 * also when Redis isn't configured (local development).
 */
async function claimFreeGeneration(req: Request): Promise<boolean> {
  const redis = client();
  if (!redis) return true;
  const claimed = await redis.set(anonFreeKey(req), Date.now(), { nx: true, ex: ANON_FREE_TTL_SECONDS });
  return claimed != null;
}

/** Give back a claimed free run when no job ended up being created. */
export async function releaseFreeGeneration(req: Request): Promise<void> {
  const redis = client();
  if (!redis) return;
  await redis.del(anonFreeKey(req));
}

// The free run is claimed just before the job is created, and remembered
// against that job. If the job later fails, the browser that started it sees
// the failure while polling and the run is handed back: a failure on our side
// or a site that blocks us should not cost the visitor their one free try.
const ANON_FREE_JOB_PREFIX = 'rl:generate:anon-free-job';
const ANON_FREE_JOB_TTL_SECONDS = 24 * 60 * 60;

/** Remember which job used this client's (already claimed) free run. */
export async function linkFreeGenerationToJob(req: Request, jobId: string): Promise<void> {
  const redis = client();
  if (!redis) return;
  await redis.set(`${ANON_FREE_JOB_PREFIX}:${jobId}`, anonFreeKey(req), { ex: ANON_FREE_JOB_TTL_SECONDS });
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

function signedInLimiter(): LimiterLike | null {
  if (_testBackend) return _testBackend.signedIn;
  const redis = client() as Redis | null;
  if (!redis) return null;
  if (_signedInLimiter) return _signedInLimiter;
  _signedInLimiter = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(SIGNED_IN_RUNS_PER_HOUR, '1 h'),
    analytics: true,
    prefix: 'rl:generate:user',
  });
  return _signedInLimiter;
}

// Hard ceiling for anonymous traffic — 3 generations per hour per client IP.
// This is the enforcement layer that can't be reset by the client (unlike the
// __anon_id cookie). The one-free-generation gate sits on top as a UX nudge.
function anonIpLimiter(): LimiterLike | null {
  if (_testBackend) return _testBackend.anonIp;
  const redis = client() as Redis | null;
  if (!redis) return null;
  if (_anonIpLimiter) return _anonIpLimiter;
  _anonIpLimiter = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(ANON_NETWORK_RUNS_PER_HOUR, '1 h'),
    analytics: true,
    prefix: 'rl:generate:anon-ip',
  });
  return _anonIpLimiter;
}

/**
 * Give back a signed-in user's hourly run that was counted but never turned
 * into a started job (the job couldn't be saved or queued). The sliding
 * window accepts a negative rate as a refund.
 */
export async function refundSignedInRun(userId: string): Promise<void> {
  const limiter = signedInLimiter();
  if (!limiter) return;
  await limiter.limit(userId, { rate: -1 });
}

// ─── Site-wide daily cap ─────────────────────────────────────────────────
// Per-visitor limits don't bound total spend: accounts are free, so many
// accounts or networks can each use their own allowance. This counter caps
// how many runs the whole site starts per UTC day (editors exempt). A run
// that never starts gives its count back.
const DAILY_PREFIX = 'rl:generate:daily';
const DAILY_TTL_SECONDS = 2 * 24 * 60 * 60;

export function dailyKey(now = new Date()): string {
  return `${DAILY_PREFIX}:${now.toISOString().slice(0, 10)}`;
}

let _dailyCapOverride: number | null = null;
/** Tests only. */
export function __setDailyCapForTests(cap: number | null): void {
  _dailyCapOverride = cap;
}
function dailyCap(): number {
  return _dailyCapOverride ?? env.GENERATION_DAILY_CAP;
}

/** Runs started today, site-wide (0 when Redis isn't configured). */
export async function runsStartedToday(): Promise<number> {
  const redis = client();
  if (!redis) return 0;
  return Number((await redis.get<number>(dailyKey())) ?? 0);
}

/** Anonymous runs together may use at most this share of the daily cap, so
 * visitors rotating addresses can't lock signed-in users out for the day. */
const ANON_DAILY_SHARE = 0.5;

export function anonDailyKey(now = new Date()): string {
  return `${DAILY_PREFIX}:anon:${now.toISOString().slice(0, 10)}`;
}

async function incrToday(redis: NonNullable<ReturnType<typeof client>>, key: string): Promise<number> {
  const n = await redis.incr(key);
  if (n === 1) await redis.expire(key, DAILY_TTL_SECONDS);
  return n;
}

/**
 * Count one run against today's cap (and, for anonymous runs, their share of
 * it). False (and nothing counted) when full. The anonymous share is not given
 * back by releaseDailyRun: a run that fails to start is rare, and erring
 * towards fewer anonymous runs is the safe side.
 */
async function claimDailyRun(anonymous: boolean): Promise<boolean> {
  const redis = client();
  if (!redis) return true;
  const key = dailyKey();
  if ((await incrToday(redis, key)) > dailyCap()) {
    await redis.decr(key);
    return false;
  }
  if (anonymous) {
    const anonKey = anonDailyKey();
    if ((await incrToday(redis, anonKey)) > Math.max(1, Math.floor(dailyCap() * ANON_DAILY_SHARE))) {
      await redis.decr(anonKey);
      await redis.decr(key);
      return false;
    }
  }
  return true;
}

/** Give back a run counted against today's cap that never started. */
export async function releaseDailyRun(): Promise<void> {
  const redis = client();
  if (!redis) return;
  await redis.decr(dailyKey());
}

/** The message for a signed-in person at their hourly generation limit. */
export function hourlyLimitMessage(limit: number, retryAfterSeconds: number): string {
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  return `You've hit the generation limit (${limit} per hour). Try again in about ${minutes} min.`;
}

/**
 * Give back what a signed-in run took (its hourly slot and its share of the
 * daily cap) when the run then fails to start. Never throws.
 */
export async function giveBackSignedInRun(
  result: Pick<RateLimitResult, 'signedInRunCounted' | 'dailyRunCounted'>,
  userId: string,
  tag: string,
): Promise<void> {
  if (result.signedInRunCounted) {
    await refundSignedInRun(userId).catch((err) =>
      console.error(`[${tag}] could not refund hourly run:`, err instanceof Error ? err.message : String(err)),
    );
  }
  if (result.dailyRunCounted) {
    await releaseDailyRun().catch((err) =>
      console.error(`[${tag}] could not release daily count:`, err instanceof Error ? err.message : String(err)),
    );
  }
}

/**
 * Put back whatever a request took from the per-visitor limits when the
 * daily cap then refuses it.
 */
async function undoVisitorClaim(input: RateLimitInput, result: RateLimitResult): Promise<void> {
  if (result.freeRunClaimed) await releaseFreeGeneration(input.req).catch(() => {});
  if (result.signedInRunCounted && input.userId) await refundSignedInRun(input.userId).catch(() => {});
}

function closedResult(closed: 'paused' | 'daily_cap'): RateLimitResult {
  return { ok: false, retryAfter: 0, limit: 0, remaining: 0, tier: 'closed', closed };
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
  // generations — and are not stopped by the pause or the daily cap.
  if (input.isEditor) {
    return { ok: true, retryAfter: 0, limit: Infinity, remaining: Infinity, tier: 'editor' };
  }
  if (env.GENERATION_DISABLED) return closedResult('paused');

  const result = await visitorGate(input);
  if (!result.ok || result.tier === 'disabled') return result;
  try {
    if (await claimDailyRun(result.tier === 'anonymous')) return { ...result, dailyRunCounted: true };
  } catch (error) {
    console.error('[rate-limit] daily cap check failed:', safeDiagnosticErrorDetail(error));
    if (env.NODE_ENV === 'production') {
      await undoVisitorClaim(input, result);
      return { ok: false, retryAfter: 0, limit: 0, remaining: 0, tier: 'unavailable', unavailable: true };
    }
    return result;
  }
  await undoVisitorClaim(input, result);
  return closedResult('daily_cap');
}

/** The per-visitor limits: one free anonymous run, network and hourly windows. */
async function visitorGate(input: RateLimitInput): Promise<RateLimitResult> {

  const configuration: RateLimitConfiguration = _testBackend ? 'configured' : redisRateLimitConfiguration({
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
        ...(r.success ? { signedInRunCounted: true as const } : {}),
      };
    }

    // Anonymous: claim the one free run FIRST, atomically, so a visitor who
    // already used it always hears that (and their retries never spend the
    // network-wide ceiling below), and parallel requests can't each get one.
    if (!(await claimFreeGeneration(input.req))) {
      return { ok: false, retryAfter: 0, limit: 1, remaining: 0, tier: 'anonymous' };
    }

    // Then the hard per-IP ceiling (3/hour), shared by everyone behind the
    // same address. This is the real abuse gate: the client can't reset it.
    // slidingWindow.limit() consumes, so it runs only on the anonymous path.
    // If it refuses, the free run claimed above is given back.
    const ipLimiter = anonIpLimiter();
    if (!ipLimiter) {
      if (env.NODE_ENV === 'production') {
        await releaseFreeGeneration(input.req);
        return { ok: false, retryAfter: 0, limit: 0, remaining: 0, tier: 'unavailable', unavailable: true };
      }
      return { ok: true, retryAfter: 0, limit: Infinity, remaining: Infinity, tier: 'disabled' };
    }
    let r: Awaited<ReturnType<Ratelimit['limit']>>;
    try {
      r = await ipLimiter.limit(`ip:${getClientIp(input.req)}`);
    } catch (error) {
      await releaseFreeGeneration(input.req).catch(() => {});
      throw error;
    }
    if (!r.success) await releaseFreeGeneration(input.req);
    return {
      ok: r.success,
      retryAfter: r.success ? 0 : Math.max(0, Math.ceil((r.reset - Date.now()) / 1000)),
      limit: r.success ? 1 : r.limit,
      remaining: r.success ? 1 : r.remaining,
      tier: 'anonymous',
      ...(r.success ? { freeRunClaimed: true as const } : {}),
    };
  } catch (error) {
    console.error('[rate-limit] limiter failed:', safeDiagnosticErrorDetail(error));
    return env.NODE_ENV === 'production'
      ? { ok: false, retryAfter: 0, limit: 0, remaining: 0, tier: 'unavailable', unavailable: true }
      : { ok: true, retryAfter: 0, limit: Infinity, remaining: Infinity, tier: 'disabled' };
  }
}
