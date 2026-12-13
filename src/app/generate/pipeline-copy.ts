/**
 * Copy and step data for the /generate page: failure messages for each
 * public error code, and the pipeline phases shown while a run is going.
 */

// Upload runs are stored for the progress pill as "upload:<brand name>".
export const UPLOAD_JOB_PREFIX = "upload:";

// Public failure codes from publicGenerationError() (src/lib/auth/job-access.ts)
// mapped to copy a person can act on. The raw codes are never shown.
export interface JobErrorCopy {
  /** Short tag before the message: only "error" when it's on our side. */
  label: string;
  message: string;
  /** Status line under the form. */
  footer: string;
  /** Offer the screenshot upload as the way forward. */
  screenshot: boolean;
}

export const SITE_BLOCKS_BOTS: JobErrorCopy = {
  label: "blocked",
  message:
    "This website blocks bots and automated tools, so we can't read it from the link. UIUXskills is working fine. Upload a screenshot of the site instead.",
  footer: "the website refused automated access · a screenshot upload works",
  screenshot: true,
};

export const OUR_SIDE: JobErrorCopy = {
  label: "error",
  message: "Something went wrong on our side while making this design skill. Try again in a minute, or try another URL.",
  footer: "our pipeline failed · try again in a minute",
  screenshot: false,
};

export const JOB_ERRORS: Record<string, JobErrorCopy> = {
  site_not_supported: SITE_BLOCKS_BOTS,
  site_blocks_automation: SITE_BLOCKS_BOTS,
  page_not_found: {
    label: "not found",
    message:
      "That page says it doesn't exist (404). Check the link for typos, or try the site's homepage.",
    footer: "page not found · check the link",
    screenshot: false,
  },
  site_down: {
    label: "site down",
    message:
      "That website answered with a server error, so it may be down right now. That's on their side. Try again later, or upload a screenshot.",
    footer: "the website returned an error · try later or upload a screenshot",
    screenshot: true,
  },
  page_unreachable: {
    label: "couldn't open",
    message:
      "We couldn't open that page. The site may be slow or the page reader had a hiccup. Try again in a few minutes, or upload a screenshot.",
    footer: "couldn't open the page · try again or upload a screenshot",
    screenshot: true,
  },
  generation_timed_out: {
    label: "slow",
    message:
      "This is taking much longer than usual. It may still finish in the background: check Your design skills (if you're signed in) or the library in a few minutes, or upload a screenshot instead.",
    footer: "taking longer than usual · it may still finish",
    screenshot: true,
  },
  page_too_sparse: {
    label: "not enough to read",
    message:
      "We couldn't find enough colors and fonts on this page to describe its design. Try the site's homepage, or upload a clear screenshot of it.",
    footer: "page too sparse · try the homepage or a screenshot",
    screenshot: true,
  },
  image_too_sparse: {
    label: "not enough to read",
    message:
      "We couldn't find enough colors and text styles in this screenshot. Try a full-width screenshot of the homepage with a heading, body text and buttons visible.",
    footer: "screenshot too sparse · try a fuller screenshot",
    screenshot: false,
  },
  image_unreadable: {
    label: "couldn't read",
    message:
      "We couldn't read a design from this image. Try a sharp PNG or JPG screenshot of the page at full width (not a photo of a screen).",
    footer: "couldn't read the image · try a sharper screenshot",
    screenshot: false,
  },
  already_in_progress: {
    label: "taken for now",
    message:
      "Another run for this address started a moment before this one, so we stopped this one to avoid two copies. Try again in a few minutes, or upload a screenshot instead.",
    footer: "this address is taken for now · a screenshot upload still works",
    screenshot: true,
  },
  job_missing: {
    label: "lost track",
    message:
      "We lost track of this run: it may have been started in another browser or account. Check Your design skills if you're signed in, or start it again.",
    footer: "run not found for this browser",
    screenshot: false,
  },
  unreachable: {
    label: "can't reach us",
    message:
      "We couldn't reach UIUXskills for several minutes, so we stopped checking. Your run may still have finished: check Your design skills if you're signed in, or the progress pill in the top bar.",
    footer: "couldn't reach UIUXskills",
    screenshot: false,
  },
  generation_failed: OUR_SIDE,
};

export function jobErrorCopy(code: string | null | undefined): JobErrorCopy {
  return (code && JOB_ERRORS[code]) || OUR_SIDE;
}

export interface JobPollResult {
  jobId: string;
  status: "queued" | "running" | "completed" | "failed";
  currentStep: string | null;
  errorMessage: string | null;
  errorStep: string | null;
  resultBundleId: string | null;
  resultBundleSlug: string | null;
  companionStartedAt: string | null;
  companionDoneAt: string | null;
}

export type PipelineStep = {
  id: string;
  label: string;
  tool: string;
  detail: string;
  durationMs: number;
  /**
   * Backend `currentStep` values that mark this phase as active. A phase
   * is `active` when the polled `currentStep` is in this list, `done`
   * when stepIdx has advanced past it.
   */
  steps?: string[];
};

/**
 * Bundle pipeline phases (URL mode). 4 visible phases that each group
 * one or more backend `currentStep` values from
 * `lib/generator/scrape-and-extract.ts`. Each phase contains at least
 * one slow operation (Firecrawl, Gemini, or Sonnet) so the elapsed
 * timer always shows meaningful real time — never "0.0s".
 */
export const BUNDLE_STEPS_URL: PipelineStep[] = [
  {
    id: "collect",
    label: "Read the page",
    tool: "Firecrawl",
    detail: "Open the site, wait for it to load, take a screenshot and read its styles",
    durationMs: 15000,
    steps: ["scraping", "checking-screenshot", "parsing-computed"],
  },
  {
    id: "extract",
    label: "Find the design",
    tool: "Gemini 3.5 Flash",
    detail: "Pick out the colors, fonts, spacing and components",
    durationMs: 13000,
    steps: ["extracting", "resolving-orphans"],
  },
  {
    id: "author",
    label: "Write the DESIGN.md",
    tool: "Gemini 3.5 Flash",
    detail: "Describe the design system as rules an AI tool can follow",
    durationMs: 19000,
    steps: ["persisting", "writing-design-md"],
  },
  {
    id: "validate",
    label: "Check it",
    tool: "@google/design.md",
    detail: "Check the file is valid, test color contrast, measure how complete it is",
    durationMs: 2000,
    steps: ["linting", "scoring"],
  },
  {
    id: "companion",
    label: "Companion prompt",
    tool: "Claude Sonnet",
    detail: "Instructions for Claude to build in this style (finishes a little later)",
    durationMs: 15000,
    steps: [],
  },
];

/** Upload variant — same 5-phase shape, image-only first phase. */
export const BUNDLE_STEPS_UPLOAD: PipelineStep[] = [
  {
    id: "process",
    label: "Read the image",
    tool: "Decode + validate",
    detail: "Check the file and get it ready",
    durationMs: 1500,
    steps: ["processing-image"],
  },
  {
    id: "extract",
    label: "Find the design",
    tool: "Gemini 3.5 Flash",
    detail: "Pick out the colors, fonts, spacing and components from the image",
    durationMs: 15000,
    steps: ["extracting", "resolving-orphans"],
  },
  {
    id: "author",
    label: "Write the DESIGN.md",
    tool: "Gemini 3.5 Flash",
    detail: "Describe the design system as rules an AI tool can follow",
    durationMs: 19000,
    steps: ["persisting", "writing-design-md"],
  },
  {
    id: "validate",
    label: "Check it",
    tool: "@google/design.md",
    detail: "Check the file is valid, test color contrast, measure how complete it is",
    durationMs: 2000,
    steps: ["linting", "scoring"],
  },
  {
    id: "companion",
    label: "Companion prompt",
    tool: "Claude Sonnet",
    detail: "Instructions for Claude to build in this style (finishes a little later)",
    durationMs: 15000,
    steps: [],
  },
];

/** Formats per-step elapsed time. Pending shows nothing, active shows
 * live counter, done shows actual measured duration. */
export function formatStepElapsed(
  entry: { startedAt: number; endedAt: number | null } | undefined,
  state: "done" | "active" | "pending",
): string {
  if (state === "pending" || !entry) return "—";
  const end = entry.endedAt ?? Date.now();
  const seconds = (end - entry.startedAt) / 1000;
  return `${seconds.toFixed(1)}s`;
}
