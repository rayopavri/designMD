/**
 * Starts an editor re-run of one DESIGN.md: the shared steps behind the
 * single re-run and bulk re-run admin routes, so the two can't drift apart.
 *
 *   1. Refuse bundles with neither a scrapeable source URL nor a kept
 *      original upload (upload-mode skills made before originals were kept).
 *   2. Refuse while a live run (first run or re-run, within the lease) exists.
 *   3. Mark dead runs for the bundle failed, so a late wake-up can't write
 *      over the replacement.
 *   4. Insert the re-run job and enqueue it. If the enqueue fails, mark the
 *      job failed at once, otherwise it would block every later re-run.
 */
import { createHash } from 'node:crypto';
import { db } from '@/lib/db/client';
import { generationJobs } from '@/lib/db/schema';
import { enqueueTask } from '@/lib/queue';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';
import { loadUploadSource } from '@/lib/storage/upload-sources';
import { activeRunForBundle } from './active-run';
import { failUnqueuedJob, supersedeDeadRuns } from './job-steps';

export interface RerunBundle {
  id: string;
  sourceUrl: string | null;
  sourceUrlNormalized: string | null;
  /** Upload-mode skills: the kept original image (private bucket path). */
  sourceImagePath?: string | null;
  /** Brand name for an upload re-run (the skill's title). */
  title?: string;
}

export type StartRerunResult =
  | { ok: true; jobId: string }
  | { ok: false; reason: 'no_source' | 'source_unavailable' }
  | { ok: false; reason: 'in_flight'; jobId: string }
  | { ok: false; reason: 'create_failed' | 'queue_failed' };

export async function startRerun(opts: {
  bundle: RerunBundle;
  editorId: string;
  /** Editor notes threaded into extraction + authoring; not stored. */
  feedback?: string;
  /** Take the screenshot in a live browser session (scrape-and-extract.ts). */
  live?: boolean;
  /** QStash delay, to stagger bulk re-runs. */
  delaySeconds?: number;
  tag: string;
}): Promise<StartRerunResult> {
  const { bundle } = opts;
  const hasUrl = Boolean(bundle.sourceUrl && !bundle.sourceUrl.startsWith('upload://'));
  if (!hasUrl && !bundle.sourceImagePath) {
    return { ok: false, reason: 'no_source' };
  }

  const inFlight = await activeRunForBundle(bundle.id);
  if (inFlight) return { ok: false, reason: 'in_flight', jobId: inFlight.id };

  // Upload-mode skill: run again from the kept original image.
  let upload: { imageBase64: string; mimeType: string } | null = null;
  if (!hasUrl && bundle.sourceImagePath) {
    upload = await loadUploadSource(bundle.sourceImagePath);
    if (!upload) return { ok: false, reason: 'source_unavailable' };
  }

  await supersedeDeadRuns(bundle.id, 'Superseded by manual re-run: no progress within the run lease.');

  const hash = upload ? createHash('sha256').update(Buffer.from(upload.imageBase64, 'base64')).digest('hex') : null;
  // The run lease counts from updated_at (warm-db's lost-dispatch watchdog,
  // activeRunForBundle, supersedeDeadRuns). A delayed job can't start before
  // its delay, so its lease starts then too. Without this, bulk re-runs
  // queued more than the lease apart were failed as "dispatch lost" before
  // QStash delivered them.
  const updatedAt = scheduledStart(opts.delaySeconds);
  const [job] = await db
    .insert(generationJobs)
    .values(
      upload && hash
        ? {
            url: `upload://${hash}`,
            normalizedUrl: null,
            sourceType: 'upload',
            imageData: upload.imageBase64,
            imageMimeType: upload.mimeType,
            imageHash: hash,
            brandName: (bundle.title ?? '').trim().slice(0, 120) || 'Untitled',
            status: 'queued',
            userId: opts.editorId,
            targetBundleId: bundle.id,
            autoPublish: false,
            updatedAt,
          }
        : {
            url: bundle.sourceUrl!,
            normalizedUrl: bundle.sourceUrlNormalized,
            sourceType: 'url',
            status: 'queued',
            userId: opts.editorId,
            targetBundleId: bundle.id,
            autoPublish: false,
            updatedAt,
          },
    )
    .returning({ id: generationJobs.id });
  if (!job) return { ok: false, reason: 'create_failed' };

  try {
    await enqueueTask(
      'scrape-and-extract',
      { jobId: job.id, feedback: opts.feedback, ...(opts.live ? { live: true } : {}) },
      opts.delaySeconds ? { delaySeconds: opts.delaySeconds } : undefined,
    );
  } catch (err) {
    console.error(`[${opts.tag}] enqueue failed:`, safeDiagnosticErrorDetail(err));
    await failUnqueuedJob(opts.tag, job.id);
    return { ok: false, reason: 'queue_failed' };
  }
  return { ok: true, jobId: job.id };
}

/** When a job enqueued with this QStash delay can first start. */
export function scheduledStart(delaySeconds: number | undefined, now: number = Date.now()): Date {
  return new Date(now + Math.max(0, delaySeconds ?? 0) * 1000);
}
