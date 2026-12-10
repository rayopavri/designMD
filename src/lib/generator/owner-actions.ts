// What the owner of a design skill may do with it from "Your design skills".
// Editors keep their own, wider controls in the admin area.

export type OwnerAction = 'delete' | 'unpublish' | 'regenerate';

export type OwnerActionCheck = { ok: true } | { ok: false; httpStatus: number; message: string };

const REGENERATABLE = new Set(['personal', 'pending_review']);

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
