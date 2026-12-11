/**
 * Generation refusals for the admin dashboard (abuse_signals table). Holds
 * no IP or URL: the signal type, the rate-limit tier and reason, and the
 * user id when signed in.
 */
import { db } from '@/lib/db/client';
import { abuseSignals } from '@/lib/db/schema';

export type RefusalSignal = 'rate_limited' | 'daily_limit' | 'paused';

/** Never throws: logging a refusal must not change the response. */
export async function recordRefusal(input: {
  signal: RefusalSignal;
  userId: string | null;
  tier: string;
  reason?: string;
}): Promise<void> {
  try {
    await db.insert(abuseSignals).values({
      userId: input.userId,
      signalType: input.signal,
      details: { tier: input.tier, ...(input.reason ? { reason: input.reason } : {}) },
    });
  } catch (err) {
    console.warn('[abuse-signals] could not record refusal:', err instanceof Error ? err.message : 'unknown error');
  }
}
