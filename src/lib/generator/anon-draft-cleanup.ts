/**
 * Archives anonymous drafts nobody claimed. A signed-out visitor's free run
 * leaves a private draft with no owner (bundles.created_by null, status
 * personal). Signing in from the same browser claims it
 * (/api/me/claim-bundles). The anon cookie lives 30 days, so after that the
 * draft can never be claimed: archive it. Archiving is reversible: an editor
 * can still restore it from /admin/bundles.
 */
import { and, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { bundles, generationJobs } from '@/lib/db/schema';

/** Matches the anon cookie's lifetime (anon-token.ts). */
export const ANON_DRAFT_RETENTION_DAYS = 30;
/** Drafts archived per pass, so one pass stays quick. */
const CLEANUP_BATCH = 200;

export function anonDraftCutoff(now: Date): Date {
  return new Date(now.getTime() - ANON_DRAFT_RETENTION_DAYS * 24 * 60 * 60 * 1000);
}

/** Archives up to CLEANUP_BATCH unclaimed anonymous drafts older than the cutoff. Returns their slugs. */
export async function archiveUnclaimedAnonDrafts(now = new Date()): Promise<string[]> {
  // A draft a run is still writing (a re-run, say) is left alone.
  const liveJob = db
    .select({ one: sql`1` })
    .from(generationJobs)
    .where(
      and(
        or(eq(generationJobs.resultBundleId, bundles.id), eq(generationJobs.targetBundleId, bundles.id)),
        inArray(generationJobs.status, ['queued', 'running']),
      ),
    );
  const stale = db
    .select({ id: bundles.id })
    .from(bundles)
    .where(
      and(
        eq(bundles.status, 'personal'),
        isNull(bundles.createdBy),
        lt(bundles.createdAt, anonDraftCutoff(now)),
        sql`NOT EXISTS (${liveJob})`,
      ),
    )
    .limit(CLEANUP_BATCH);
  const archived = await db
    .update(bundles)
    .set({ status: 'archived', updatedAt: now })
    // Re-checked here so a draft claimed meanwhile is never archived.
    .where(and(sql`${bundles.id} IN (${stale})`, eq(bundles.status, 'personal'), isNull(bundles.createdBy)))
    .returning({ slug: bundles.slug });
  return archived.map((r) => r.slug);
}
