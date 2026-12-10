// What to do when someone asks to generate a website that already has an
// active design skill. Only one active design skill per website is allowed,
// so either the old one is freed (archived) or the request is refused with a
// reason the client turns into plain copy (see existingBundleMessage).

export type ExistingBundleFacts = {
  status: string;
  createdBy: string | null;
  hasDesignMd: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type ExistingBundleReason =
  | 'published'
  | 'yours'
  | 'in_progress'
  | 'in_review'
  | 'draft_held'
  | 'draft_stale_sign_in';

export type ExistingBundleDecision =
  | { kind: 'free'; why: 'abandoned' | 'stale_draft' }
  | { kind: 'block'; reason: ExistingBundleReason };

// Longer than the slowest possible run (8-minute status timeout plus the
// supervisor's resume), so a draft still being written is never touched.
export const ABANDONED_DRAFT_AGE_MS = 20 * 60 * 1000;

// Someone else's finished private draft that nobody has touched for a week
// stops holding the website: a signed-in visitor can generate a fresh one.
export const STALE_DRAFT_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function decideExistingBundle(
  existing: ExistingBundleFacts,
  userId: string | null,
  now: number,
): ExistingBundleDecision {
  const isDraft = existing.status === 'personal';
  // updatedAt, not just createdAt: a re-run touches the row when it starts.
  const lastTouched = Math.max(existing.createdAt.getTime(), existing.updatedAt.getTime());
  if (isDraft && !existing.hasDesignMd && lastTouched < now - ABANDONED_DRAFT_AGE_MS) {
    return { kind: 'free', why: 'abandoned' };
  }
  if (existing.status === 'published') return { kind: 'block', reason: 'published' };
  if (userId && existing.createdBy === userId) return { kind: 'block', reason: 'yours' };
  if (isDraft && !existing.hasDesignMd) return { kind: 'block', reason: 'in_progress' };
  if (isDraft) {
    const stale = existing.updatedAt.getTime() < now - STALE_DRAFT_AGE_MS;
    if (!stale) return { kind: 'block', reason: 'draft_held' };
    return userId ? { kind: 'free', why: 'stale_draft' } : { kind: 'block', reason: 'draft_stale_sign_in' };
  }
  return { kind: 'block', reason: 'in_review' };
}
