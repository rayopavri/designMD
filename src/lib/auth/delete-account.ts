/**
 * Removes a person's account data, in one transaction.
 *
 * Most references to users.id have no ON DELETE rule, so the user row can
 * only be deleted once every reference is cleared. What happens to each:
 *
 *   - their private drafts (personal / pending_review / rejected / flagged)
 *     are archived and no longer linked to them;
 *   - their published design skills stay in the library, without their name
 *     (created_by cleared) — they are public contributions;
 *   - votes, generation jobs, verification applications and bans: deleted;
 *   - favorites: deleted by the existing ON DELETE CASCADE;
 *   - places where they acted as an editor or reviewer: the link is cleared.
 *
 * The Firebase user is deleted separately by the caller.
 */
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '@/lib/db/client';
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

export async function deleteAccountData(userId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const now = new Date();
    // Their own design skills: private ones are archived, public ones stay.
    await tx
      .update(bundles)
      .set({ status: 'archived', createdBy: null, claimedBy: null, updatedAt: now })
      .where(and(eq(bundles.createdBy, userId), inArray(bundles.status, [...PRIVATE_STATUSES])));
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
  });
}

