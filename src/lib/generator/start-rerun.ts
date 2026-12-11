/**
 * Starts an editor re-run of one design skill: the shared steps behind the
 * single re-run and bulk re-run admin routes, so the two can't drift apart.
 *
 *   1. Refuse bundles without a scrapeable source URL (upload-only bundles).
 *   2. Refuse while a live run (first run or re-run, within the lease) exists.
 *   3. Mark dead runs for the bundle failed, so a late wake-up can't write
 *      over the replacement.
 *   4. Insert the re-run job and enqueue it. If the enqueue fails, mark the
 *      job failed at once, otherwise it would block every later re-run.
 */
import { db } from '@/lib/db/client';
import { generationJobs } from '@/lib/db/schema';
import { enqueueTask } from '@/lib/queue';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';
import { activeRunForBundle } from './active-run';
import { failUnqueuedJob, supersedeDeadRuns } from './job-steps';

export interface RerunBundle {
  id: string;
  sourceUrl: string | null;
  sourceUrlNormalized: string | null;
}

export type StartRerunResult =
  | { ok: true; jobId: string }
  | { ok: false; reason: 'no_source' }
  | { ok: false; reason: 'in_flight'; jobId: string }
  | { ok: false; reason: 'create_failed' | 'queue_failed' };

export async function startRerun(opts: {
  bundle: RerunBundle;
  editorId: string;
  /** Editor notes threaded into extraction + authoring; not stored. */
  feedback?: string;
  /** QStash delay, to stagger bulk re-runs. */
  delaySeconds?: number;
  tag: string;
}): Promise<StartRerunResult> {
  const { bundle } = opts;
  if (!bundle.sourceUrl || bundle.sourceUrl.startsWith('upload://')) {
    return { ok: false, reason: 'no_source' };
  }

  const inFlight = await activeRunForBundle(bundle.id);
  if (inFlight) return { ok: false, reason: 'in_flight', jobId: inFlight.id };
  await supersedeDeadRuns(bundle.id, 'Superseded by manual re-run: no progress within the run lease.');

  const [job] = await db
    .insert(generationJobs)
    .values({
      url: bundle.sourceUrl,
      normalizedUrl: bundle.sourceUrlNormalized,
      sourceType: 'url',
      status: 'queued',
      userId: opts.editorId,
      targetBundleId: bundle.id,
      autoPublish: false,
    })
    .returning({ id: generationJobs.id });
  if (!job) return { ok: false, reason: 'create_failed' };

  try {
    await enqueueTask(
      'scrape-and-extract',
      { jobId: job.id, feedback: opts.feedback },
      opts.delaySeconds ? { delaySeconds: opts.delaySeconds } : undefined,
    );
  } catch (err) {
    console.error(`[${opts.tag}] enqueue failed:`, safeDiagnosticErrorDetail(err));
    await failUnqueuedJob(opts.tag, job.id);
    return { ok: false, reason: 'queue_failed' };
  }
  return { ok: true, jobId: job.id };
}
