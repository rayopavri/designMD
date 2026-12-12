/**
 * Task queue abstraction.
 *
 * Production (Vercel): publishes to Upstash QStash, which guarantees
 * delivery to the worker URL with retries. This replaces the previous
 * fire-and-forget `void fetch()` pattern, which was unreliable on
 * Vercel serverless — the platform can freeze the runtime the moment
 * the parent function returns, before the unawaited fetch lands.
 *
 * Local dev (INLINE_TASKS=true, no QSTASH_TOKEN): we POST to our own
 * internal task route via fetch. Same fire-and-forget shape as before,
 * which is fine on a long-running dev server.
 *
 * Worker auth:
 *   - QStash deliveries are verified by signature (assertQStashSignature)
 *   - Local inline calls carry x-internal-task-token (assertInternalTaskAuth)
 *   - Worker routes call assertTaskAuth which auto-detects which mode.
 */
import { Client, Receiver } from '@upstash/qstash';
import { env } from '@/lib/env';
import { safeGenerationErrorDetail } from '@/lib/auth/job-access';

export type TaskName =
  | 'scrape-and-extract'
  | 'author-design-md'
  | 'refine-design-md'
  | 'generate-companion'
  | 'capture-screenshot'
  | 'backfill-screenshot'
  | 'discover-fetch'
  | 'discover-classify';

export interface EnqueueResult {
  inline: boolean;
}

/** Inline worker dispatch is a local/test convenience, never a production path. */
export function canUseInlineDispatch(nodeEnv: string, inlineTasks: boolean): boolean {
  return nodeEnv !== 'production' && inlineTasks;
}

let qstashClient: Client | null = null;
function getQStash(): Client | null {
  if (!env.QSTASH_TOKEN) return null;
  if (!qstashClient) {
    qstashClient = new Client({ token: env.QSTASH_TOKEN });
  }
  return qstashClient;
}

let qstashReceiver: Receiver | null = null;
function getReceiver(): Receiver | null {
  if (!env.QSTASH_CURRENT_SIGNING_KEY || !env.QSTASH_NEXT_SIGNING_KEY) return null;
  if (!qstashReceiver) {
    qstashReceiver = new Receiver({
      currentSigningKey: env.QSTASH_CURRENT_SIGNING_KEY,
      nextSigningKey: env.QSTASH_NEXT_SIGNING_KEY,
    });
  }
  return qstashReceiver;
}

export interface EnqueueOptions {
  /** Seconds QStash will wait before delivering to the worker. Used for
   * staggering bulk re-runs so we don't burst Firecrawl / Gemini / Anthropic. */
  delaySeconds?: number;
}

export async function enqueueTask<P>(
  name: TaskName,
  payload: P,
  opts?: EnqueueOptions,
): Promise<EnqueueResult> {
  const client = getQStash();
  const workerUrl = `${env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, '')}/api/internal/tasks/${name}`;

  if (client) {
    try {
      await client.publishJSON({
        url: workerUrl,
        body: payload as Record<string, unknown>,
        // 1 retry covers transient network blips. Higher counts amplified
        // hang failures into 10+ min "stuck running" UI: each retry calls
        // setJobStep at the top of the worker, bumping updatedAt and
        // resetting the watchdog window, so the user sat through 3
        // back-to-back 120s function timeouts before the row could be
        // marked failed. The Gemini / Anthropic calls now have their own
        // in-process timeouts that throw cleanly inside the worker, so
        // genuine failures surface immediately instead of via retry storm.
        retries: 1,
        ...(opts?.delaySeconds && opts.delaySeconds > 0
          ? { delay: opts.delaySeconds }
          : {}),
      });
      return { inline: false };
    } catch (err) {
      console.error(`[task:${name}] QStash publish failed:`, safeGenerationErrorDetail(err));
      throw new Error('Task dispatch failed');
    }
  }

  if (canUseInlineDispatch(env.NODE_ENV, env.INLINE_TASKS)) {
    // Inline (dev) dispatch ignores delay — workers fire immediately.
    await runInline(name, payload, workerUrl);
    return { inline: true };
  }

  if (env.NODE_ENV === 'production') {
    // env.ts rejects this at startup. Keep the runtime guard for alternate
    // deployments that bypass validation, and do not disclose configuration.
    throw new Error('Task queue configuration unavailable');
  }

  throw new Error(
    'No task dispatch configured. Set QSTASH_TOKEN or INLINE_TASKS=true outside production.',
  );
}

async function runInline<P>(name: TaskName, payload: P, url: string): Promise<void> {
  if (!env.INTERNAL_TASK_TOKEN) {
    throw new Error('INTERNAL_TASK_TOKEN is required to dispatch inline tasks');
  }
  void fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-internal-task-token': env.INTERNAL_TASK_TOKEN,
    },
    body: JSON.stringify(payload),
  })
    .then(async (res) => {
      if (!res.ok) {
        console.error(`[task:${name}] worker returned non-success status: ${res.status}`);
      }
    })
    .catch((err: unknown) => {
      console.error(`[task:${name}] inline dispatch failed:`, safeGenerationErrorDetail(err));
    });
}

/** Last path segment (the worker name), ignoring repeated or trailing slashes. */
function workerName(pathname: string): string {
  return pathname.split('/').filter(Boolean).pop() ?? '';
}

/** Path of the URL a QStash JWT was published to, or null. */
export function signedSubjectPath(signature: string): string | null {
  try {
    const part = signature.split('.')[1];
    if (!part) return null;
    const claims = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as { sub?: unknown };
    if (typeof claims.sub !== 'string') return null;
    return new URL(claims.sub).pathname;
  } catch {
    return null;
  }
}

/**
 * True when the (already verified) QStash JWT was published to the same worker
 * as `pathname`. Only the worker name is compared, so a host alias, a base URL
 * with a trailing slash (which yields "//api/...") or a rewrite can't break
 * every delivery, while a message for one worker still can't be replayed to
 * another. Exported for tests.
 */
export function signedForPath(signature: string, pathname: string): boolean {
  const subject = signedSubjectPath(signature);
  if (subject === null) return false;
  const want = workerName(pathname);
  return want !== '' && workerName(subject) === want;
}

export async function assertQStashSignature(req: Request): Promise<string> {
  const receiver = getReceiver();
  if (!receiver) {
    throw new Response(JSON.stringify({ error: 'QStash signing keys not configured' }), {
      status: 500,
      headers: { 'content-type': 'application/json' },
    });
  }
  const signature = req.headers.get('upstash-signature');
  if (!signature) {
    throw new Response(JSON.stringify({ error: 'Missing upstash-signature header' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });
  }
  const body = await req.text();
  let isValid = false;
  try {
    isValid = await receiver.verify({ signature, body });
  } catch {
    // Malformed signatures are unauthenticated requests, not internal errors.
    isValid = false;
  }
  // The signature is genuine; also make sure it was made for THIS worker, so a
  // captured message can't be replayed to a different one. Paths are compared
  // (not the whole URL) so a host alias can't break every delivery.
  if (isValid && !signedForPath(signature, new URL(req.url).pathname)) {
    console.warn(
      `[qstash] signature made for a different worker; rejected (signed for ${signedSubjectPath(signature) ?? 'unknown'}, received ${new URL(req.url).pathname})`,
    );
    isValid = false;
  }
  if (!isValid) {
    throw new Response(JSON.stringify({ error: 'Invalid QStash signature' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });
  }
  return body;
}

export function assertInternalTaskAuth(req: Request): void {
  if (env.NODE_ENV === 'production') {
    throw new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });
  }

  if (!env.INTERNAL_TASK_TOKEN) {
    throw new Response(JSON.stringify({ error: 'Internal token not configured' }), {
      status: 500,
      headers: { 'content-type': 'application/json' },
    });
  }
  const got = req.headers.get('x-internal-task-token');
  if (got !== env.INTERNAL_TASK_TOKEN) {
    throw new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });
  }
}

/**
 * Worker routes call this single helper. Auto-detects QStash vs inline.
 * QStash mode reads the raw body for signature verification, so it
 * also returns the parsed JSON body — routes should use the returned
 * value rather than calling req.json() again.
 */
export async function assertTaskAuth<T = unknown>(req: Request): Promise<T> {
  if (env.NODE_ENV === 'production') {
    const body = await assertQStashSignature(req);
    return JSON.parse(body) as T;
  }

  if (req.headers.get('upstash-signature')) {
    const body = await assertQStashSignature(req);
    return JSON.parse(body) as T;
  }
  assertInternalTaskAuth(req);
  return (await req.json()) as T;
}
