/**
 * GET /api/generate/[id]
 *
 * Poll a generator job's status. A UUID identifies a job but does not grant
 * access: signed-in jobs require their owner session and anonymous jobs
 * require the httpOnly browser token that created them.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { bundles, generationJobs } from '@/lib/db/schema';
import { getCurrentUser } from '@/lib/auth/session';
import { readAnonToken } from '@/lib/auth/anon-token';
import {
  getAuthorizedGenerationJobStatus,
  type GenerationJobStatusDependencies,
} from '@/lib/auth/generation-job-status-route';
import { rateLimitByIp, tooManyRequests } from '@/lib/rate-limit/by-ip';
import { refundFreeGenerationForJob } from '@/lib/rate-limit';
import { UUID_RE } from '@/lib/security/uuid';

export const runtime = 'nodejs';

async function storedStatus(id: string): Promise<string | null> {
  const [row] = await db
    .select({ status: generationJobs.status })
    .from(generationJobs)
    .where(eq(generationJobs.id, id))
    .limit(1);
  return row?.status ?? null;
}

interface RouteContext {
  params: Promise<{ id: string }>;
}


const productionDependencies: GenerationJobStatusDependencies = {
  async findJob(id) {
    // Only the columns the status needs: never the uploaded screenshot or the
    // pipeline payload, which can be megabytes and are polled every few seconds.
    const [job] = await db
      .select({
        id: generationJobs.id,
        url: generationJobs.url,
        status: generationJobs.status,
        currentStep: generationJobs.currentStep,
        errorStep: generationJobs.errorStep,
        errorMessage: generationJobs.errorMessage,
        resultBundleId: generationJobs.resultBundleId,
        createdAt: generationJobs.createdAt,
        updatedAt: generationJobs.updatedAt,
        companionStartedAt: generationJobs.companionStartedAt,
        companionDoneAt: generationJobs.companionDoneAt,
        sourceType: generationJobs.sourceType,
        userId: generationJobs.userId,
        anonToken: generationJobs.anonToken,
      })
      .from(generationJobs)
      .where(eq(generationJobs.id, id))
      .limit(1);
    return job ?? null;
  },
  async getViewer() {
    const [user, anonToken] = await Promise.all([getCurrentUser(), readAnonToken()]);
    return { userId: user?.id ?? null, anonToken };
  },
  async findBundleSlug(bundleId) {
    const [bundle] = await db
      .select({ slug: bundles.slug })
      .from(bundles)
      .where(eq(bundles.id, bundleId))
      .limit(1);
    return bundle?.slug ?? null;
  },
  now: () => Date.now(),
  logLookupFailure(detail) {
    console.error('[/api/generate/[id]] status lookup failed:', detail);
  },
};

export async function GET(req: NextRequest, ctx: RouteContext) {
  // Loose per-IP cap — the client polls this every couple seconds while a job
  // runs, so keep the ceiling well above legitimate poll frequency.
  const rl = await rateLimitByIp(req, { limit: 120, window: '1 m', prefix: 'rl:job-status' });
  if (!rl.ok) return tooManyRequests(rl);

  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
  }

  const res = await getAuthorizedGenerationJobStatus(id, productionDependencies);
  // Only the viewer allowed to see this job gets a 200, so this hands the
  // anonymous free run back to the browser whose run just failed.
  if (res.status === 200) {
    const body = (await res.clone().json().catch(() => null)) as { status?: unknown } | null;
    // Only when the run really failed: a slow run is reported as failed after
    // RUN_REPORTED_TIMEOUT_MS while the supervisor may still resume it.
    if (body?.status === 'failed' && (await storedStatus(id)) === 'failed') {
      await refundFreeGenerationForJob(id).catch((err) =>
        console.error('[/api/generate/[id]] free-run refund failed:', err instanceof Error ? err.message : 'unknown'),
      );
    }
  }
  return res;
}
