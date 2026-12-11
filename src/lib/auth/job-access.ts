/**
 * Authorization and response-shaping helpers for generation jobs.
 *
 * The anonymous token is an httpOnly browser cookie, not a substitute for a
 * job ID. Editor tooling has its own requireEditor-protected routes; this
 * public polling helper deliberately grants no role-based bypass.
 */
export interface GenerationJobAccess {
  userId: string | null;
  anonToken: string | null;
}

export interface GenerationJobForPublicStatus {
  id: string;
  url: string;
  status: string;
  currentStep: string | null;
  errorStep: string | null;
  errorMessage: string | null;
  resultBundleId: string | null;
  createdAt: Date | null;
  updatedAt: Date | null;
  companionStartedAt: Date | null;
  companionDoneAt: Date | null;
  /** 'url' or 'upload'; picks upload-specific failure codes. */
  sourceType?: string | null;
}

export interface PublicGenerationJobStatus {
  jobId: string;
  url: string;
  status: string;
  currentStep: string | null;
  errorMessage: string | null;
  errorStep: string | null;
  resultBundleId: string | null;
  resultBundleSlug: string | null;
  createdAt: Date | null;
  updatedAt: Date | null;
  companionStartedAt: Date | null;
  companionDoneAt: Date | null;
}

/** Removes URL userinfo from legacy rows before they reach a public response. */
export function sanitizePublicJobUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (!parsed.username && !parsed.password) return url;
    parsed.username = '';
    parsed.password = '';
    return parsed.toString();
  } catch {
    // New jobs are rejected before persistence. Preserve non-URL legacy values
    // because they cannot contain URL userinfo as parsed by the URL standard.
    return url;
  }
}

/** Authorizes a job owner or the anonymous browser that created the job. */
export function canReadGenerationJob(job: GenerationJobAccess, viewer: GenerationJobAccess): boolean {
  if (job.userId) return viewer.userId === job.userId;
  return Boolean(job.anonToken && viewer.anonToken === job.anonToken);
}

/**
 * Stable public failure codes. Never pass a provider, database, worker, or
 * persisted error string to the browser: those details are for logs/admin
 * diagnostics only.
 */
export function publicGenerationError(
  status: string,
  step: string | null,
  sourceType: string | null = null,
): string {
  if (status !== 'failed') return 'generation_failed';
  const upload = sourceType === 'upload';
  if (step === 'watchdog' || step === 'supervisor-reap') return 'generation_timed_out';
  if (step === 'scraping-blocked') return 'site_blocks_automation';
  if (step === 'scraping-unsupported') return 'site_not_supported';
  if (step === 'scraping-not-found') return 'page_not_found';
  if (step === 'scraping-site-down') return 'site_down';
  if (step === 'scraping') return 'page_unreachable';
  if (step === 'extracting-sparse') return upload ? 'image_too_sparse' : 'page_too_sparse';
  if (upload && (step === 'processing-image' || step === 'extracting')) return 'image_unreadable';
  if (step === 'persisting-duplicate') return 'already_in_progress';
  return 'generation_failed';
}

/**
 * Produces the public polling payload. A missing job stays null so the route
 * can return the same 404 response for unknown and unauthorized IDs.
 */
export function publicGenerationJobStatus(
  job: GenerationJobForPublicStatus | null,
  options: { resultBundleSlug: string | null; isStuck?: boolean },
): PublicGenerationJobStatus | null {
  if (!job) return null;

  const status = options.isStuck ? 'failed' : job.status;
  const failureStep = options.isStuck ? 'watchdog' : job.errorStep;
  const failed = status === 'failed';

  return {
    jobId: job.id,
    url: sanitizePublicJobUrl(job.url),
    status,
    currentStep: job.currentStep,
    errorMessage: failed ? publicGenerationError(status, failureStep, job.sourceType ?? null) : null,
    errorStep: failed ? 'generation_failed' : null,
    // The draft is linked to its run as soon as it exists, but it is only
    // "the result" once the run has completed.
    resultBundleId: status === 'completed' ? job.resultBundleId : null,
    resultBundleSlug: status === 'completed' ? options.resultBundleSlug : null,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    companionStartedAt: job.companionStartedAt,
    companionDoneAt: job.companionDoneAt,
  };
}

export { safeGenerationErrorDetail } from '@/lib/security/diagnostics';
