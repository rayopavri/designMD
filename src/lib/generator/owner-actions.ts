// What the owner of a design skill may do with it from "Your design skills".
// Editors keep their own, wider controls in the admin area.

export type OwnerAction = 'delete' | 'unpublish' | 'regenerate' | 'submit' | 'withdraw';

/**
 * Minimum quality score (0–100) to submit a draft to the library. The score is
 * the Jev quality score (src/lib/quality/), or the coverage score when no
 * TYPESAFE_API_KEY is set. Calibrated on 30 published bundles (scores 69–84)
 * against degraded copies of them (22–30).
 */
export const SUBMIT_MIN_QUALITY = 50;
/** Auto-publish jobs (bulk uploads, editor runs) publish at or above this score. */
export const AUTO_PUBLISH_MIN_QUALITY = 70;

export type QualityCheck = { ok: true } | { ok: false; reasons: string[] };

/**
 * Whether a finished draft clears the bar for the review queue, with the
 * reasons in plain words when it doesn't. The checker's error count comes
 * from the lint summary stored in review_notes ("errors=N").
 */
/** Saved on a bundle whose DESIGN.md was written but whose checks failed to run. */
export const CHECKS_DID_NOT_RUN_NOTE =
  "Quality checks didn't run on this version (the DESIGN.md itself was saved). Re-run it to check it.";

export function checkSubmitQuality(input: {
  hasDesignMd: boolean;
  coverageScore: number | null;
  reviewNotes: string | null;
}): QualityCheck {
  if (!input.hasDesignMd) return { ok: false, reasons: ['The DESIGN.md is still being written.'] };
  const reasons: string[] = [];
  const errors = Number(/errors=(\d+)/.exec(input.reviewNotes ?? '')?.[1] ?? NaN);
  if (Number.isNaN(errors)) {
    reasons.push("The DESIGN.md checker hasn't run on this version. Re-run it first.");
  } else if (errors > 0) {
    reasons.push(
      `The DESIGN.md checker found ${errors} ${errors === 1 ? 'error' : 'errors'} (broken tokens or references). Re-run to try again.`,
    );
  }
  const quality = input.coverageScore;
  if (quality !== null && quality < SUBMIT_MIN_QUALITY) {
    reasons.push(
      `Its quality score is ${quality}/100; the library needs at least ${SUBMIT_MIN_QUALITY}. Try the site's homepage, or re-run.`,
    );
  }
  return reasons.length === 0 ? { ok: true } : { ok: false, reasons };
}

export type OwnerActionCheck = { ok: true } | { ok: false; httpStatus: number; message: string };

const REGENERATABLE = new Set(['personal']);

export function checkOwnerAction(
  action: OwnerAction,
  status: string,
  canRegenerate: boolean,
): OwnerActionCheck {
  if (status === 'archived') {
    return { ok: false, httpStatus: 404, message: 'This design skill has already been deleted.' };
  }
  switch (action) {
    case 'delete':
      return { ok: true };
    case 'submit':
      return status === 'personal'
        ? { ok: true }
        : { ok: false, httpStatus: 409, message: 'Only a private draft can be submitted to the library.' };
    case 'withdraw':
      return status === 'pending_review'
        ? { ok: true }
        : { ok: false, httpStatus: 409, message: "This design skill isn't waiting for review, so there's nothing to withdraw." };
    case 'unpublish':
      return status === 'published'
        ? { ok: true }
        : { ok: false, httpStatus: 409, message: "This design skill isn't published, so there's nothing to unpublish." };
    case 'regenerate':
      if (!canRegenerate) {
        return {
          ok: false,
          httpStatus: 409,
          message: 'This was made from an uploaded screenshot, so it can’t be re-run. Delete it and upload a new screenshot instead.',
        };
      }
      if (status === 'published') {
        return {
          ok: false,
          httpStatus: 409,
          message: 'Unpublish it first, so the new version is checked before it goes back in the library.',
        };
      }
      if (status === 'pending_review') {
        return {
          ok: false,
          httpStatus: 409,
          message: 'Withdraw it from review first, so editors don’t review a version that is changing.',
        };
      }
      if (!REGENERATABLE.has(status)) {
        return {
          ok: false,
          httpStatus: 409,
          message: 'An editor is handling this design skill, so it can’t be re-run right now. You can still delete it.',
        };
      }
      return { ok: true };
  }
}
