/**
 * One set of "is this run dead?" timings for the whole generation flow.
 * Import these instead of writing minutes inline: the order below matters,
 * and different numbers in different places used to let a second paid run
 * start while the first one was about to be resumed.
 *
 *   RUN_LEASE_MS < RUN_REPORTED_TIMEOUT_MS < ABANDONED_DRAFT_AGE_MS
 *
 * No imports: this file is used by client components too.
 */

/**
 * A queued or running job with no progress for this long is dead. Longer
 * than one worker's 300s Vercel limit (plus margin), so a worker that is
 * still legitimately running is never treated as dead. Used by the
 * supervisor, the cleanup cron, in-flight reuse and the owner actions.
 */
export const RUN_LEASE_MS = 7 * 60 * 1000;

/**
 * After this long without progress, the person watching is told the run is
 * taking much longer than usual (it may still finish). Also when the
 * companion prompt is shown as not coming, and when browsers stop polling.
 */
export const RUN_REPORTED_TIMEOUT_MS = 8 * 60 * 1000;

/**
 * How long the companion prompt may stay "pending" before we say it isn't
 * coming. Longer than the lease, so the supervisor's re-send of a lost
 * companion (companion-recovery.ts) has time to land first.
 */
export const COMPANION_GIVE_UP_MS = 12 * 60 * 1000;

/**
 * How long a browser keeps a started run in local storage to reattach to it
 * (the /generate page and the top-bar pill). Longer than the reported timeout,
 * so a slow run is still found after a reload.
 */
export const STORED_RUN_MAX_AGE_MS = 10 * 60 * 1000;
