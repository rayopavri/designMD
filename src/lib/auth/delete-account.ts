/**
 * Removes a person's account data, in one transaction.
 *
 * Most references to users.id have no ON DELETE rule, so the user row can
 * only be deleted once every reference is cleared. What happens to each:
 *
 *   - their private drafts (personal / pending_review / rejected / flagged)
 *     are permanently deleted (hardDeleteBundlesIn); the caller removes their
 *     stored screenshots and refreshes their pages once this commits;
 *   - their published DESIGN.md files stay in the library, without their name
 *     (created_by cleared) — they are public contributions;
 *   - votes, generation jobs, verification applications and bans: deleted;
 *   - favorites: deleted by the existing ON DELETE CASCADE;
 *   - places where they acted as an editor or reviewer: the link is cleared.
 *
 * The Firebase user is deleted separately by the caller.
 */
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { hardDeleteBundlesIn, type DeletedBundle } from '@/lib/db/queries/hard-delete';
import {
  abuseSignals,
  bannedUsers,
  bundleRequests,
  bundleVotes,
  bundles,
  discoveryCandidates,
  domainBlocklist,
  generationJobs,
  guardrailRejections,
  users,
  verificationApplications,
} from '@/lib/db/schema';

const PRIVATE_STATUSES = ['personal', 'pending_review', 'rejected', 'flagged'] as const;

export interface DeletedAccountData {
  /** Private drafts removed: for screenshot clean-up and page refresh. */
  deletedDrafts: DeletedBundle[];
  /** Published DESIGN.md files kept without a name: their pages show the change. */
  anonymisedSlugs: string[];
}

export async function deleteAccountData(userId: string): Promise<DeletedAccountData> {
  return db.transaction(async (tx) => {
    const now = new Date();
    // Their own DESIGN.md files: private ones are deleted, public ones stay.
    const drafts = await tx
      .select({ id: bundles.id })
      .from(bundles)
      .where(and(eq(bundles.createdBy, userId), inArray(bundles.status, [...PRIVATE_STATUSES])));
    const deletedDrafts = await hardDeleteBundlesIn(tx, drafts.map((d) => d.id));
    // Archived ones too: they were theirs and are no longer shown anywhere.
    const archived = await tx
      .select({ id: bundles.id })
      .from(bundles)
      .where(and(eq(bundles.createdBy, userId), eq(bundles.status, 'archived')));
    deletedDrafts.push(...(await hardDeleteBundlesIn(tx, archived.map((d) => d.id))));
    const anonymised = await tx
      .select({ slug: bundles.slug })
      .from(bundles)
      .where(eq(bundles.createdBy, userId));
    await tx
      .update(bundles)
      .set({ createdBy: null, updatedAt: now })
      .where(eq(bundles.createdBy, userId));
    await tx.update(bundles).set({ claimedBy: null }).where(eq(bundles.claimedBy, userId));
    await tx.update(bundles).set({ reviewedBy: null }).where(eq(bundles.reviewedBy, userId));
    await tx
      .update(bundles)
      .set({ companionPromptUpdatedBy: null })
      .where(eq(bundles.companionPromptUpdatedBy, userId));

    await tx.delete(bundleVotes).where(eq(bundleVotes.userId, userId));
    await tx.delete(generationJobs).where(eq(generationJobs.userId, userId));
    await tx.delete(verificationApplications).where(eq(verificationApplications.userId, userId));
    await tx.update(verificationApplications).set({ reviewedBy: null }).where(eq(verificationApplications.reviewedBy, userId));
    await tx.delete(bannedUsers).where(eq(bannedUsers.userId, userId));
    await tx.update(bannedUsers).set({ bannedBy: null }).where(eq(bannedUsers.bannedBy, userId));
    await tx.update(bundleRequests).set({ requestedBy: null }).where(eq(bundleRequests.requestedBy, userId));
    await tx.update(discoveryCandidates).set({ reviewedBy: null }).where(eq(discoveryCandidates.reviewedBy, userId));
    await tx.update(domainBlocklist).set({ addedBy: null }).where(eq(domainBlocklist.addedBy, userId));
    await tx.update(abuseSignals).set({ userId: null }).where(eq(abuseSignals.userId, userId));
    await tx.update(guardrailRejections).set({ userId: null }).where(eq(guardrailRejections.userId, userId));

    await tx.delete(users).where(eq(users.id, userId));
    return { deletedDrafts, anonymisedSlugs: anonymised.map((r) => r.slug) };
  });
}

