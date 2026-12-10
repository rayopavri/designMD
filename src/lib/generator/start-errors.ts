// Plain-language copy for every way POST /api/generate can refuse to start a
// job. The server returns short codes (`error`); people should never see them.

const OUR_SIDE =
  "UIUXskills is having a problem on our side, so we couldn't start this. Please try again in a minute.";

const START_ERROR_MESSAGES: Record<string, string> = {
  invalid_request: "That doesn't look like a website we can open. Check the address, e.g. stripe.com.",
  payload_too_large: "This screenshot is too large to upload. Try a smaller image (under 4 MB).",
  rate_limit_unavailable: OUR_SIDE,
  database_unavailable: OUR_SIDE,
  queue_unavailable: OUR_SIDE,
  generation_failed: OUR_SIDE,
};

/** Message for a non-OK, non-409, non-429 start response. */
export function startErrorMessage(status: number, code: unknown): string {
  if (typeof code === 'string' && START_ERROR_MESSAGES[code]) return START_ERROR_MESSAGES[code];
  if (status === 413) return START_ERROR_MESSAGES.payload_too_large;
  if (status >= 400 && status < 500) return START_ERROR_MESSAGES.invalid_request;
  return OUR_SIDE;
}

/** Message when the request never reached the server (offline, DNS, etc.). */
export const NETWORK_ERROR_MESSAGE =
  "We couldn't reach UIUXskills. Check your internet connection and try again.";

export type ExistingBundleReason = 'published' | 'yours' | 'in_progress' | 'in_review';

/** Copy for a 409: this website already has a design skill or one in progress. */
export function existingBundleMessage(reason: unknown): string {
  switch (reason) {
    case 'published':
      return 'This website already has a design skill in the library.';
    case 'yours':
      return 'You already generated a design skill for this website.';
    case 'in_review':
      return 'A design skill for this website was already made and is waiting for review. It will appear in the library once approved.';
    default:
      return 'A design skill for this website is being generated right now. Check the library again in a few minutes, or upload a screenshot instead.';
  }
}
