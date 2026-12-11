// Plain-language copy for every way POST /api/generate can refuse to start a
// job. The server returns short codes (`error`); people should never see them.

const OUR_SIDE =
  "UIUXskills is having a problem on our side, so we couldn't start this. Please try again in a minute.";

/** Short "our fault, try again" line for actions other than starting a run. */
export const OUR_SIDE_SHORT = 'UIUXskills is having a problem on our side. Try again in a minute.';

const START_ERROR_MESSAGES: Record<string, string> = {
  invalid_request: "That doesn't look like a website we can open. Check the address, e.g. stripe.com.",
  payload_too_large: "This screenshot is too large to upload. Try a smaller image (under 4 MB).",
  // Screenshot uploads.
  invalid_upload: "That upload didn't come through. Pick the screenshot again and retry.",
  image_required: "Pick a screenshot to upload.",
  brand_name_required: "Give the brand a name so we can title the design skill.",
  unsupported_image_type: "That image type isn't supported. Use a PNG, JPEG or WebP screenshot.",
  image_too_large: "This screenshot is too large to upload. Try a smaller image (under 4 MB).",
  invalid_image:
    "We couldn't read that image. It may be damaged, or a format like HEIC. Save it as PNG or JPEG and try again.",
  rate_limit_unavailable: OUR_SIDE,
  database_unavailable: OUR_SIDE,
  queue_unavailable: OUR_SIDE,
  generation_failed: OUR_SIDE,
  generation_paused:
    "Generating new design skills is paused for a little while. You can still browse the library. Please try again later.",
  daily_limit_reached:
    "UIUXskills has made as many design skills as it can today. Please try again tomorrow — the library is still open to browse.",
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

/** Copy for a 409: this address already has a design skill or one in progress. */
export function existingBundleMessage(reason: unknown): string {
  switch (reason) {
    case 'published':
      return 'This address already has a design skill in the library. (Other pages of the same site can each have their own.)';
    case 'yours':
      return 'You already generated a design skill for this address.';
    case 'in_review':
      return 'A design skill for this address was already made and is waiting for review. It will appear in the library once approved.';
    case 'draft_held':
      return "Someone made a private draft for this address without an account in the last week. If it isn't used, you can generate it yourself after a week. Or upload a screenshot of the site now.";
    case 'draft_private':
      return "Someone else has a private draft for this address. It stays theirs unless they delete it. You can still make your own by uploading a screenshot of the site.";
    case 'draft_stale_sign_in':
      return "Someone else's old draft is holding this address. Sign in and try again to generate a fresh one.";
    default:
      return 'A design skill for this address is being generated right now. Check the library again in a few minutes, or upload a screenshot instead.';
  }
}

// The sign-in prompt shown with a 429 for an anonymous visitor. Only say the
// free run is used up when it is: a shared office or school network can hit
// the hourly cap before this person has tried once.
export function rateLimitSignInPrompt(reason: unknown): string {
  return reason === 'network_hourly'
    ? 'Lots of people on your network are generating right now. Sign in to keep going.'
    : "You've used your free generation. Sign in to keep generating.";
}
