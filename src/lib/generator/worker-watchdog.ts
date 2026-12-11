/**
 * Shared hard watchdog for the AI-calling worker routes (scrape-and-extract,
 * author-design-md).
 *
 * Both routes pin maxDuration = 300s. If a job hangs (a stalled Firecrawl
 * scrape, a slow model call), Vercel SIGKILLs the function and neither the
 * in-process failJob() nor dispatchReady() runs, stranding the row in
 * `running` and tying up a batch slot until the supervisor cron reaps it.
 * The watchdog fires at 290s, leaving a ~10s window to clean up first.
 *
 * Cleanup is CAS-guarded on status='running': if the worker already committed
 * a terminal status (its own failJob ran, or the success path advanced the
 * job) the UPDATE affects zero rows and we do NOT dispatch — the in-process
 * handler already did. Without the guard the watchdog would clobber a
 * specific errorStep with 'watchdog' and double-dispatch.
 *
 * batchId comes back from RETURNING: truthy → batch job, refill its slot;
 * null → single generate, nothing to dispatch. Each DB call races a 3s
 * timeout so a hung connection can't hold us past maxDuration.
 */
import { and, eq } from 'drizzle-orm';
import { safeGenerationErrorDetail } from '@/lib/auth/job-access';
import { perf } from '@/lib/generator/perf-log';

export const WATCHDOG_MS = 290_000;
const CLEANUP_TIMEOUT_MS = 3_000;

export type WatchdogDeps = {
  /** CAS-fail the job if still running; returns the matched rows. */
  markWatchdogFailed: (jobId: string, message: string) => Promise<{ batchId: string | null }[]>;
  /** Refill free batch slots. */
  dispatch: () => Promise<unknown>;
};

export type WorkerOutcome = { ok: true } | { ok: false; watchdogFired: boolean };

function withTimeout<T>(p: Promise<T>, label: string, ms = CLEANUP_TIMEOUT_MS): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(label)), ms).unref()),
  ]);
}

async function defaultDeps(): Promise<WatchdogDeps> {
  const [{ db }, { generationJobs }, { dispatchReady }] = await Promise.all([
    import('@/lib/db/client'),
    import('@/lib/db/schema'),
    import('@/lib/generator/batch'),
  ]);
  return {
    markWatchdogFailed: (jobId, message) =>
      db
        .update(generationJobs)
        .set({
          status: 'failed',
          errorStep: 'watchdog',
          errorMessage: message.slice(0, 1000),
          phasePayload: null,
          imageData: null,
          updatedAt: new Date(),
        })
        .where(and(eq(generationJobs.id, jobId), eq(generationJobs.status, 'running')))
        .returning({ batchId: generationJobs.batchId }),
    dispatch: () => dispatchReady(),
  };
}

/**
 * Run `work` under the watchdog. Never throws: returns ok, or not-ok with
 * whether the watchdog fired (after its cleanup has run).
 */
export async function runWithWatchdog(opts: {
  tag: string;
  jobId: string;
  work: () => Promise<unknown>;
  watchdogMs?: number;
  deps?: WatchdogDeps;
}): Promise<WorkerOutcome> {
  const { tag, jobId, work } = opts;
  const watchdogMs = opts.watchdogMs ?? WATCHDOG_MS;
  let watchdogFired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const watchdog = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      watchdogFired = true;
      reject(new Error(`Worker watchdog: exceeded ${watchdogMs}ms budget`));
    }, watchdogMs);
    timer.unref?.();
  });

  const t0 = Date.now();
  try {
    await Promise.race([work(), watchdog]);
    perf(`worker.${tag}`, 'done', Date.now() - t0, { jobId });
    return { ok: true };
  } catch (err) {
    // The run was ended elsewhere (cancel, watchdog, newer run): a clean stop.
    if (!watchdogFired && err instanceof Error && err.name === 'RunNotLiveError') {
      console.info(`[task:${tag}] job ${jobId} no longer running; stopped`);
      return { ok: true };
    }
    const message = safeGenerationErrorDetail(err);
    perf(`worker.${tag}`, watchdogFired ? 'watchdog' : 'err', Date.now() - t0, { jobId });
    console.error(`[task:${tag}] uncaught:`, message);
    if (watchdogFired) await cleanUpAfterWatchdog(tag, jobId, message, opts.deps);
    return { ok: false, watchdogFired };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function cleanUpAfterWatchdog(
  tag: string,
  jobId: string,
  message: string,
  injected?: WatchdogDeps,
): Promise<void> {
  let deps: WatchdogDeps;
  try {
    deps = injected ?? (await defaultDeps());
  } catch (err) {
    console.error(`[task:${tag}] watchdog deps failed:`, safeGenerationErrorDetail(err));
    return;
  }

  let rows: { batchId: string | null }[] | null = null;
  try {
    rows = await withTimeout(deps.markWatchdogFailed(jobId, message), 'failJob db timeout');
  } catch (err) {
    console.error(`[task:${tag}] watchdog failJob failed:`, safeGenerationErrorDetail(err));
    return;
  }

  if (rows.length === 0) {
    console.warn(
      `[task:${tag}] watchdog fired but row no longer running — skipping dispatch (in-process handler already terminated)`,
    );
    return;
  }
  if (!rows[0].batchId) return; // single generate: nothing to dispatch

  try {
    await withTimeout(Promise.resolve(deps.dispatch()), 'dispatchReady timeout');
  } catch (err) {
    console.error(`[task:${tag}] watchdog dispatchReady failed:`, safeGenerationErrorDetail(err));
  }
}
