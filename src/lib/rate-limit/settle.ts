/**
 * What /api/generate does with the quota its gate took, once the request is
 * answered: a run that started keeps it; anything else gives it back.
 *
 *   - anonymous free run: linked to the job it started (so a failed run can
 *     refund it later), or released when no job was created;
 *   - signed-in hourly run: refunded when no job was started (the save or the
 *     queue failed);
 *   - site-wide daily count: given back when no job was started.
 *
 * Never throws: the job, if any, is already running and must still be
 * returned to the browser.
 */
export type QuotaTaken = {
  freeRunClaimed: boolean;
  /** userId whose hourly run was counted, or null. */
  countedRunFor: string | null;
  /** Counted against the site-wide daily cap. */
  dailyRunCounted: boolean;
};

export type SettleDeps = {
  linkFreeRun: (jobId: string) => Promise<void>;
  releaseFreeRun: () => Promise<void>;
  refundSignedInRun: (userId: string) => Promise<void>;
  releaseDailyRun: () => Promise<void>;
  onError: (what: string, err: unknown) => void;
};

/** startedJobId: the job this request started (a 202 with a jobId), else null. */
export async function settleQuota(taken: QuotaTaken, startedJobId: string | null, deps: SettleDeps): Promise<void> {
  if (taken.freeRunClaimed) {
    try {
      if (startedJobId) await deps.linkFreeRun(startedJobId);
      else await deps.releaseFreeRun();
    } catch (err) {
      deps.onError('free-run bookkeeping', err);
    }
  }
  if (taken.countedRunFor && !startedJobId) {
    try {
      await deps.refundSignedInRun(taken.countedRunFor);
    } catch (err) {
      deps.onError('hourly-run refund', err);
    }
  }
  if (taken.dailyRunCounted && !startedJobId) {
    try {
      await deps.releaseDailyRun();
    } catch (err) {
      deps.onError('daily-count release', err);
    }
  }
}
