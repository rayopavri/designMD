"use client";

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Check, Globe, Image as ImageIcon, Loader2, RefreshCw, ShieldCheck, Upload, X as XIcon } from "lucide-react";
import { SectionLabel } from "@/components/ui/Shell";
import { saveActiveGenJob, clearActiveGenJob, readStoredJob } from "@/hooks/useActiveGenJob";
import {
  BG,
  BORDER,
  BORDER_SOFT,
  INK,
  INK_ON_LIGHT,
  LIME,
  MONO,
  MUTED,
  PEACH,
  SUB,
  SURFACE,
  SURFACE_2,
} from "@/lib/ui-data/tokens";
import { TYPE_META } from "@/lib/ui-data/items";
import { openAuthModal, useAuth } from "@/lib/ui-data/mockAuth";
import {
  compressImageForUpload,
  formatBytes,
  MAX_RAW_BYTES,
  MAX_UPLOAD_BYTES,
} from "@/lib/image/compress";
import { parseSiteInput } from "@/lib/generator/url";
import { NETWORK_ERROR_MESSAGE, existingBundleMessage, rateLimitSignInPrompt, startErrorMessage } from "@/lib/generator/start-errors";

type Status = "idle" | "running" | "done" | "failed";

// Upload runs are stored for the progress pill as "upload:<brand name>".
const UPLOAD_JOB_PREFIX = "upload:";

// Public failure codes from publicGenerationError() (src/lib/auth/job-access.ts)
// mapped to copy a person can act on. The raw codes are never shown.
interface JobErrorCopy {
  /** Short tag before the message: only "error" when it's on our side. */
  label: string;
  message: string;
  /** Status line under the form. */
  footer: string;
  /** Offer the screenshot upload as the way forward. */
  screenshot: boolean;
}

const SITE_BLOCKS_BOTS: JobErrorCopy = {
  label: "blocked",
  message:
    "This website blocks bots and automated tools, so we can't read it from the link. UIUXskills is working fine. Upload a screenshot of the site instead.",
  footer: "the website refused automated access · a screenshot upload works",
  screenshot: true,
};

const OUR_SIDE: JobErrorCopy = {
  label: "error",
  message: "Something went wrong on our side while making this design skill. Try again in a minute, or try another URL.",
  footer: "our pipeline failed · try again in a minute",
  screenshot: false,
};

const JOB_ERRORS: Record<string, JobErrorCopy> = {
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
  generation_failed: OUR_SIDE,
};

function jobErrorCopy(code: string | null | undefined): JobErrorCopy {
  return (code && JOB_ERRORS[code]) || OUR_SIDE;
}

interface JobPollResult {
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

type PipelineStep = {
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
const BUNDLE_STEPS_URL: PipelineStep[] = [
  {
    id: "collect",
    label: "Read the page",
    tool: "Firecrawl",
    detail: "Open the site, take a screenshot and read its styles",
    durationMs: 10000,
    steps: ["scraping", "parsing-computed"],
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
const BUNDLE_STEPS_UPLOAD: PipelineStep[] = [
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

/** Anyone can run the generator and see metadata for the resulting draft;
 * the draft body itself is blurred until they sign in. Keeping a single
 * component (no signed-out branch with different hook count) means hook
 * order stays stable across the signed-out → signed-in transition. */
function Generate({ modelLabel = "Gemini 3.5 Flash" }: { modelLabel?: string }) {
  return (
    <Suspense fallback={null}>
      <GenerateContent modelLabel={modelLabel} />
    </Suspense>
  );
}

function GenerateContent({ modelLabel }: { modelLabel: string }) {
  const { user } = useAuth();
  const _router = useRouter();
  const navigate = (path: string) => _router.push(path);
  const search = useSearchParams().toString();
  const prefillUrl = useMemo(() => {
    const raw = new URLSearchParams(search).get("url");
    if (!raw) return "";
    // Reject obviously-invalid prefills so a bad inbound link doesn't
    // wedge the input. /generate's own validation surfaces detail.
    if (raw.length > 2000) return "";
    return raw;
  }, [search]);
  const [url, setUrl] = useState(prefillUrl);
  const [status, setStatus] = useState<Status>("idle");
  const [stepIdx, setStepIdx] = useState(-1);
  const [validation, setValidation] = useState<string | null>(null);
  const timersRef = useRef<number[]>([]);
  const [existingSlug, setExistingSlug] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [backgroundMsg, setBackgroundMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  // Public failure code from the job poll; drives the "upload instead" action.
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [companionStartedAt, setCompanionStartedAt] = useState<string | null>(null);
  const [companionDoneAt, setCompanionDoneAt] = useState<string | null>(null);
  const pollRef = useRef<number | null>(null);
  // Per-step start times keyed by step index. Captured every time stepIdx
  // advances. Used to compute real elapsed for done steps + live elapsed
  // for the active step.
  const [stepTimes, setStepTimes] = useState<{ startedAt: number; endedAt: number | null }[]>([]);
  // Force re-render every 250ms while pipeline runs so the active step's
  // live timer ticks up smoothly without spamming setState.
  const [, setTick] = useState(0);
  // Source mode: 'url' uses the scrape pipeline; 'upload' takes a screenshot.
  const [bundleMode, setBundleMode] = useState<"url" | "upload">("url");
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadPreview, setUploadPreview] = useState<string | null>(null);
  const [brandName, setBrandName] = useState("");
  // Browser-side image prep: we downscale + re-encode large screenshots
  // before upload so they clear Vercel's ~4.5 MB request-body cap.
  const [preparing, setPreparing] = useState(false);
  const [origBytes, setOrigBytes] = useState<number | null>(null);

  // On mount, check if there's an active generation job from a previous
  // page visit and reconnect to it so the user doesn't lose progress.
  useEffect(() => {
    const stored = readStoredJob();
    // A run that already ended is shown by the top-bar pill (with its link);
    // reopening it here would bounce a new visit to the old result.
    if (!stored || stored.finishedAt) return;
    if (stored.url.startsWith(UPLOAD_JOB_PREFIX)) {
      setBundleMode("upload");
      setBrandName(stored.url.slice(UPLOAD_JOB_PREFIX.length));
    } else {
      setUrl(stored.url);
    }
    setStatus("running");
    setStepIdx(0);
    pollJob(stored.jobId);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Steps for the visual pipeline — URL vs upload variant. The model-driven
  // phases (extract/author) show the live provider's model label so the copy
  // always matches what actually runs (see activeModelLabel()).
  const steps = useMemo(() => {
    const base = bundleMode === "upload" ? BUNDLE_STEPS_UPLOAD : BUNDLE_STEPS_URL;
    return base.map((s) =>
      s.id === "extract" || s.id === "author"
        ? {
            ...s,
            tool: modelLabel,
            detail:
              s.id === "author" ? `${modelLabel} · write canonical DESIGN.md` : s.detail,
          }
        : s,
    );
  }, [bundleMode, modelLabel]);
  const meta = TYPE_META.bundle;
  const bundleSteps = steps;

  const host = (() => {
    try {
      if (!url) return "";
      const site = parseSiteInput(url);
      if (!site.ok) throw new Error(site.reason);
      return new URL(site.url).hostname.replace(/^www\./, "");
    } catch {
      return url.replace(/^https?:\/\//i, "").replace(/^www\./i, "").split("/")[0];
    }
  })();

  // Handle a picked/dropped file: validate, then downscale + re-encode in
  // the browser so big screenshots clear the platform body-size cap. Falls
  // back to the raw file if compression isn't possible; the server guard is
  // the backstop. Async, with a "preparing" state to gate submit.
  async function handlePickFile(raw: File | null) {
    setValidation(null);
    if (uploadPreview) URL.revokeObjectURL(uploadPreview);
    if (!raw) {
      setUploadFile(null);
      setUploadPreview(null);
      setOrigBytes(null);
      return;
    }
    if (!raw.type.startsWith("image/")) {
      setValidation("That file isn't an image. Use a PNG, JPEG, or WebP screenshot.");
      return;
    }
    if (raw.size > MAX_RAW_BYTES) {
      setValidation(
        `That image is ${formatBytes(raw.size)} — please use one under ${formatBytes(MAX_RAW_BYTES)}.`,
      );
      return;
    }

    setPreparing(true);
    setOrigBytes(raw.size);
    setUploadFile(null);
    setUploadPreview(null);
    try {
      const result = await compressImageForUpload(raw);
      setUploadFile(result.file);
      setUploadPreview(URL.createObjectURL(result.file));
      if (result.file.size > MAX_UPLOAD_BYTES) {
        setValidation(
          "This screenshot is still too large after optimizing. Try cropping it or uploading a smaller capture.",
        );
      }
    } catch {
      setUploadFile(raw);
      setUploadPreview(URL.createObjectURL(raw));
    } finally {
      setPreparing(false);
    }
  }

  function start() {
    setValidation(null);

    // No auth gate — anonymous users can generate. Sign-in is now an
    // upsell for upcoming history/favorites features, surfaced in the
    // header rather than blocking the generator.

    // ─── Upload mode ──────────────────────────────────────
    if (bundleMode === "upload") {
      if (preparing) {
        setValidation("Hang on — still optimizing the image.");
        return;
      }
      if (!uploadFile) {
        setValidation("Pick a screenshot to upload.");
        return;
      }
      if (!brandName.trim()) {
        setValidation("Give the brand a name so we can title the design skill.");
        return;
      }
      clearTimers();
      stopPolling();
      setStatus("running");
      setStepIdx(0);
      setExistingSlug(null);
    setNoticeMsg(null);
      setErrorMsg(null);
      setErrorCode(null);
      void startBundleUpload(uploadFile, brandName.trim());
      return;
    }

    // ─── URL mode ─────────────────────────────────────────
    // "https://" and "www." are optional — see parseSiteInput.
    const site = parseSiteInput(url);
    if (!site.ok) {
      setValidation(
        site.reason === "empty"
          ? "Type or paste a website to begin — e.g. stripe.com."
          : site.reason === "host"
          ? "Include the full site name with its ending, like stripe.com or linear.app."
          : "That doesn't look like a website. Try something like stripe.com or github.com/owner/repo.",
      );
      return;
    }

    clearTimers();
    stopPolling();
    setStatus("running");
    setStepIdx(0);
    setExistingSlug(null);
    setNoticeMsg(null);
    setErrorMsg(null);
    setErrorCode(null);

    void startBundleJob(site.url);
  }

  async function startBundleJob(submitUrl: string) {
    try {
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: submitUrl }),
      });
      if (res.status === 409) {
        const body = (await res.json().catch(() => ({}))) as { existingBundleSlug?: string; reason?: string };
        if (body.existingBundleSlug) {
          // Something the visitor can open: link to it instead of generating again.
          setExistingSlug(body.existingBundleSlug);
          setNoticeMsg(existingBundleMessage(body.reason));
          setStatus("idle");
          return;
        }
        setErrorCode("already_in_progress");
        setErrorMsg(existingBundleMessage(body.reason));
        setStatus("failed");
        // A week-old draft can be replaced by anyone who is signed in.
        if (body.reason === "draft_stale_sign_in") {
          openAuthModal(`/generate?url=${encodeURIComponent(submitUrl)}`, "Sign in to generate a fresh design skill for this address.");
        }
        return;
      }
      if (res.status === 429) {
        const body = await res.json().catch(() => ({} as Record<string, unknown>));
        setErrorMsg(
          typeof body.message === "string"
            ? body.message
            : "You've hit the generation rate limit. Try again later.",
        );
        setStatus("failed");
        // Anonymous visitors get one free generation — open the sign-in wall.
        if (body.tier === "anonymous") {
          openAuthModal(`/generate?url=${encodeURIComponent(submitUrl)}`, rateLimitSignInPrompt(body.reason));
        }
        return;
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: unknown };
        setErrorMsg(startErrorMessage(res.status, body.error));
        setStatus("failed");
        return;
      }
      const body = (await res.json()) as { jobId: string; currentStep: string | null };
      saveActiveGenJob(body.jobId, submitUrl);
      pollJob(body.jobId);
    } catch (err) {
      setErrorMsg(NETWORK_ERROR_MESSAGE);
      setStatus("failed");
    }
  }

  async function startBundleUpload(file: File, name: string) {
    try {
      const fd = new FormData();
      fd.append("image", file);
      fd.append("brandName", name);
      const res = await fetch("/api/generate", { method: "POST", body: fd });
      if (res.status === 429) {
        const body = await res.json().catch(() => ({} as Record<string, unknown>));
        setErrorMsg(
          typeof body.message === "string"
            ? body.message
            : "You've hit the generation rate limit. Try again later.",
        );
        setStatus("failed");
        // Anonymous visitors get one free generation — open the sign-in wall.
        if (body.tier === "anonymous") {
          openAuthModal("/generate", rateLimitSignInPrompt(body.reason));
        }
        return;
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: unknown };
        setErrorMsg(startErrorMessage(res.status, body.error));
        setStatus("failed");
        return;
      }
      const body = (await res.json()) as { jobId: string };
      saveActiveGenJob(body.jobId, `${UPLOAD_JOB_PREFIX}${name}`);
      pollJob(body.jobId);
    } catch (err) {
      setErrorMsg(NETWORK_ERROR_MESSAGE);
      setStatus("failed");
    }
  }

  function pollJob(id: string) {
    const tick = async () => {
      try {
        const res = await fetch(`/api/generate/${id}`);
        if (!res.ok) {
          if (res.status === 404) {
            setErrorCode("job_missing");
            setErrorMsg(jobErrorCopy("job_missing").message);
            setStatus("failed");
            return;
          }
          // Transient — try again on next tick.
          schedulePoll(id);
          return;
        }
        const job = (await res.json()) as JobPollResult;
        applyJobUpdate(job);
        if (job.status === "completed") {
          clearActiveGenJob();
          setStatus("done");
          // Redirect straight to the bundle's library detail page. The
          // library page loads its own data and handles all statuses
          // (pending_review, personal, published) with the appropriate
          // banner. Brief delay lets the user see the "Done" state.
          if (job.resultBundleSlug) {
            const slug = job.resultBundleSlug;
            window.setTimeout(() => {
              navigate(`/library/${slug}`);
            }, 600);
          }
          return;
        }
        if (job.status === "failed") {
          clearActiveGenJob();
          setErrorCode(job.errorMessage ?? null);
          setErrorMsg(jobErrorCopy(job.errorMessage).message);
          setStatus("failed");
          return;
        }
        schedulePoll(id);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Polling error");
        schedulePoll(id);
      }
    };
    void tick();
  }

  function schedulePoll(id: string) {
    pollRef.current = window.setTimeout(() => pollJob(id), 2000);
  }

  function stopPolling() {
    if (pollRef.current !== null) {
      clearTimeout(pollRef.current);
      pollRef.current = null;
    }
  }

  function applyJobUpdate(job: JobPollResult) {
    if (job.companionStartedAt) setCompanionStartedAt(job.companionStartedAt);
    if (job.companionDoneAt) setCompanionDoneAt(job.companionDoneAt);
    const step = job.currentStep;
    if (!step) return;
    if (step === "ready_for_review" || step === "held_as_draft" || step === "done_unchecked") {
      setStepIdx(bundleSteps.length);
      return;
    }
    // Each phase declares which backend step IDs it owns via `steps[]`.
    // Find the phase whose list contains the currently-active backend step.
    const idx = bundleSteps.findIndex((phase) =>
      phase.steps ? phase.steps.includes(step) : phase.id === step,
    );
    if (idx >= 0) setStepIdx(idx);
  }


  // Stop watching a run without cancelling it: the job keeps going on the
  // server (and has already used a generation), so keep it stored for the
  // progress pill in the top bar and tell the user where it will land.
  function stopWatching() {
    reset({ keepJob: true });
    setBackgroundMsg(
      user
        ? "This keeps running in the background. Its progress shows in the top bar on other pages, and it will appear in Your design skills when it's done."
        : "This keeps running in the background. Its progress shows in the top bar on other pages, with a link to the result when it's done.",
    );
  }

  function reset({ keepJob = false }: { keepJob?: boolean } = {}) {
    clearTimers();
    stopPolling();
    if (!keepJob) clearActiveGenJob();
    setBackgroundMsg(null);
    setStatus("idle");
    setStepIdx(-1);
    setValidation(null);
    setExistingSlug(null);
    setNoticeMsg(null);
    setErrorMsg(null);
    setErrorCode(null);
    setCompanionStartedAt(null);
    setCompanionDoneAt(null);
    // Keep bundleMode + uploadFile + brandName so a "Try another" doesn't
    // wipe what the user just configured; they can clear manually.
  }

  function clearTimers() {
    timersRef.current.forEach((t) => clearTimeout(t));
    timersRef.current = [];
  }
  useEffect(() => () => { clearTimers(); stopPolling(); }, []);

  // Record step transitions for the real-time timer. Closes the previous
  // step's endedAt and opens the new one. Resets cleanly when stepIdx
  // goes back to -1.
  useEffect(() => {
    if (stepIdx < 0) {
      setStepTimes([]);
      return;
    }
    setStepTimes((prev) => {
      const now = Date.now();
      const next = [...prev];
      // Close any earlier step that's still open.
      for (let i = 0; i < stepIdx; i++) {
        if (!next[i]) next[i] = { startedAt: now, endedAt: now };
        else if (next[i].endedAt === null) next[i] = { ...next[i], endedAt: now };
      }
      // Open the current step. If we passed the end (>= steps.length),
      // it means the pipeline finished — close the last step.
      if (stepIdx >= steps.length) {
        const last = steps.length - 1;
        if (next[last] && next[last].endedAt === null) {
          next[last] = { ...next[last], endedAt: now };
        }
      } else if (!next[stepIdx]) {
        next[stepIdx] = { startedAt: now, endedAt: null };
      }
      return next;
    });
  }, [stepIdx, steps.length]);

  // Tick the active step's live timer while the pipeline is running.
  useEffect(() => {
    if (status !== "running") return;
    const id = window.setInterval(() => setTick((t) => t + 1), 250);
    return () => clearInterval(id);
  }, [status]);



  // Total real elapsed across all steps so far (live for active step).
  const elapsedMs = (() => {
    if (stepTimes.length === 0) return 0;
    const first = stepTimes[0]?.startedAt;
    if (!first) return 0;
    const lastEnd =
      stepTimes[stepTimes.length - 1]?.endedAt ??
      (status === "running" ? Date.now() : stepTimes[stepTimes.length - 1]?.startedAt ?? first);
    return Math.max(0, lastEnd - first);
  })();

  return (
    <>
      <section className="border-b" style={{ borderColor: BORDER_SOFT }}>
        <div className="mx-auto max-w-3xl px-6 lg:px-8 pt-20 pb-12 text-center">
          <SectionLabel n="01" t="From any URL" />
          <h1 className="mt-5 text-[44px] sm:text-[56px] leading-[1.02] font-medium tracking-[-0.022em]">
            Paste any URL —
            <br />
            <span style={{ color: SUB }}>get a design.md in about a minute.</span>
          </h1>
          <p className="mt-6 text-[15px] leading-[1.65] max-w-[34rem] mx-auto" style={{ color: SUB }}>
            Point us at a brand site, or upload a screenshot. We extract the palette, type, and
            components, write a canonical design.md spec, and pair it with a companion prompt your
            AI tool can follow.
          </p>

          <div className="mt-10 mx-auto inline-flex items-center gap-1 rounded-full border p-1" style={{ borderColor: BORDER, background: SURFACE_2 }}>
              {(["url", "upload"] as const).map((m) => {
                const active = bundleMode === m;
                return (
                  <button
                    key={m}
                    type="button"
                    onClick={() => {
                      if (status === "running") return;
                      setBundleMode(m);
                      setValidation(null);
                    }}
                    disabled={status === "running"}
                    className="inline-flex items-center gap-2 h-8 rounded-full px-4 text-[12px] disabled:opacity-50"
                    style={{
                      background: active ? INK : "transparent",
                      color: active ? INK_ON_LIGHT : SUB,
                      fontWeight: active ? 600 : 400,
                    }}
                  >
                    {m === "url" ? <Globe className="h-3.5 w-3.5" /> : <ImageIcon className="h-3.5 w-3.5" />}
                    {m === "url" ? "URL" : "Upload image"}
                  </button>
                );
              })}
          </div>

          <form
            className={
              bundleMode === "upload"
                ? "mt-5 mx-auto max-w-2xl flex flex-col gap-3"
                : "mt-10 mx-auto max-w-2xl flex items-center gap-2 rounded-full border p-1.5"
            }
            style={
              bundleMode === "upload"
                ? undefined
                : { borderColor: BORDER, background: SURFACE }
            }
            onSubmit={(e) => {
              e.preventDefault();
              start();
            }}
          >
            {bundleMode === "upload" ? (
              <UploadFields
                file={uploadFile}
                preview={uploadPreview}
                onFile={handlePickFile}
                preparing={preparing}
                originalBytes={origBytes}
                brandName={brandName}
                onBrandName={(v) => {
                  setBrandName(v);
                  setValidation(null);
                }}
                status={status}
                onSubmitButton={
                  status === "idle" ? (
                    <button
                      type="submit"
                      disabled={!uploadFile || !brandName.trim() || preparing}
                      className="h-10 rounded-full px-5 text-[12.5px] font-medium inline-flex items-center justify-center gap-2 disabled:opacity-50"
                      style={{ background: INK, color: INK_ON_LIGHT }}
                    >
                      Generate from image
                    </button>
                  ) : status === "running" ? (
                    <button
                      type="button"
                      disabled
                      className="h-10 rounded-full px-5 text-[12.5px] font-medium inline-flex items-center justify-center gap-2"
                      style={{ background: INK, color: INK_ON_LIGHT }}
                    >
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Generating
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => reset()}
                      className="h-10 rounded-full px-5 text-[12.5px] font-medium inline-flex items-center justify-center gap-2"
                      style={{ background: INK, color: INK_ON_LIGHT }}
                    >
                      <RefreshCw className="h-3.5 w-3.5" /> Try another
                    </button>
                  )
                }
              />
            ) : (
              <>
                <Globe className="h-4 w-4 ml-3" style={{ color: MUTED }} />
                <input
                  type="text"
                  inputMode="url"
                  autoComplete="url"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={url}
                  onChange={(e) => {
                    setUrl(e.target.value);
                    setValidation(null);
                  }}
                  placeholder="Paste a brand URL — e.g. stripe.com, linear.app"
                  className="flex-1 h-9 bg-transparent text-[13.5px] px-1 min-w-0"
                  style={{ color: INK, fontFamily: MONO }}
                  disabled={status === "running"}
                />
                {status === "idle" ? (
                  <button
                    type="submit"
                    disabled={!url.trim()}
                    className="h-9 rounded-full px-5 text-[12.5px] font-medium inline-flex items-center gap-2 disabled:opacity-50"
                    style={{ background: INK, color: INK_ON_LIGHT }}
                  >
                    Generate <span style={{ fontFamily: MONO, color: MUTED }}>⏎</span>
                  </button>
                ) : status === "running" ? (
              <div className="inline-flex items-center gap-2">
                <button
                  type="button"
                  className="h-9 rounded-full px-5 text-[12.5px] font-medium inline-flex items-center gap-2"
                  style={{ background: INK, color: INK_ON_LIGHT }}
                  disabled
                >
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Generating
                </button>
                <button
                  type="button"
                  onClick={stopWatching}
                  className="h-9 rounded-full px-3 text-[11.5px]"
                  style={{ color: SUB, fontFamily: MONO }}
                  aria-label="Stop watching this run. It keeps running in the background."
                  title="The run keeps going in the background"
                >
                  stop watching
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => reset()}
                className="h-9 rounded-full px-5 text-[12.5px] font-medium inline-flex items-center gap-2"
                style={{ background: INK, color: INK_ON_LIGHT }}
              >
                <RefreshCw className="h-3.5 w-3.5" /> Try another
              </button>
            )}
              </>
            )}
          </form>

          {validation ? (
            <div
              role="alert"
              className="mt-4 inline-flex items-center gap-2 rounded-md border px-3 py-1.5 text-[11.5px]"
              style={{ borderColor: PEACH, background: `${PEACH}10`, color: INK, fontFamily: MONO }}
            >
              {validation}
            </div>
          ) : null}

          {status === "failed" && errorMsg ? (
            <div
              role="alert"
              className="mt-4 inline-flex items-center gap-2 rounded-md border px-3 py-1.5 text-[11.5px] max-w-2xl text-left"
              style={{ borderColor: PEACH, background: `${PEACH}10`, color: INK, fontFamily: MONO }}
            >
              <span className="shrink-0 whitespace-nowrap" style={{ color: PEACH }}>
                {jobErrorCopy(errorCode).label}
              </span>
              <span>{errorMsg}</span>
              {errorCode && jobErrorCopy(errorCode).screenshot && bundleMode === "url" ? (
                <button
                  type="button"
                  onClick={() => {
                    setBundleMode("upload");
                    setStatus("idle");
                    setErrorMsg(null);
                    setErrorCode(null);
                  }}
                  className="shrink-0 underline underline-offset-4"
                  style={{ color: INK }}
                >
                  upload a screenshot
                </button>
              ) : null}
            </div>
          ) : null}

          {/* Screen readers hear each pipeline step as it starts. */}
          <div aria-live="polite" className="sr-only">
            {status === "running" && stepIdx >= 0 && stepIdx < steps.length
              ? `Step ${stepIdx + 1} of ${steps.length}: ${steps[stepIdx]?.label}`
              : status === "done"
                ? "Done. Opening your design skill."
                : ""}
          </div>

          {backgroundMsg ? (
            <div role="status" className="mt-4 text-[11.5px] leading-[1.6]" style={{ fontFamily: MONO, color: SUB }}>
              {backgroundMsg}{" "}
              {user ? (
                <a href="/account/bundles" className="underline underline-offset-4" style={{ color: INK }}>
                  Your design skills
                </a>
              ) : null}
            </div>
          ) : null}

          {existingSlug ? (
            <div className="mt-4 inline-flex items-center gap-2 text-[11.5px]" style={{ fontFamily: MONO, color: SUB }}>
              {noticeMsg ?? "already a design skill —"}
              <a
                href={`/library/${existingSlug}`}
                className="underline underline-offset-4"
                style={{ color: INK }}
              >
                view /library/{existingSlug}
              </a>
            </div>
          ) : null}

          <div className="mt-4 text-[11px]" style={{ fontFamily: MONO, color: MUTED }}>
            {status === "idle"
              ? "1 free run · sign in for 10 an hour · results start as private drafts"
              : status === "running"
              ? `${(elapsedMs / 1000).toFixed(1)}s · step ${stepIdx + 1} of ${steps.length} · ${steps[Math.max(0, Math.min(stepIdx, steps.length - 1))]?.label ?? "starting"}`
              : status === "failed"
              ? errorCode ? jobErrorCopy(errorCode).footer : "couldn't start · see the message above"
              : `done · ${(elapsedMs / 1000).toFixed(1)}s · opening design skill…`}
          </div>
        </div>
      </section>

      {/* Pipeline + Preview */}
      <section>
        <div
          className="mx-auto max-w-6xl px-6 lg:px-8 py-16 grid grid-cols-1 lg:grid-cols-2 gap-px rounded-xl overflow-hidden"
          style={{ background: BORDER }}
        >
          <div className="p-8" style={{ background: BG }}>
            <SectionLabel n="02" t={`${meta.label} pipeline`} />
            <div className="mt-6 space-y-1.5">
              {steps.map((s, i) => {
                const isCompanion = s.id === "companion";
                const state: "done" | "active" | "pending" = isCompanion
                  ? companionDoneAt
                    ? "done"
                    : companionStartedAt
                      ? "active"
                      : "pending"
                  : stepIdx > i
                    ? "done"
                    : stepIdx === i
                      ? "active"
                      : "pending";
                const companionEntry: { startedAt: number; endedAt: number | null } | undefined =
                  isCompanion && companionStartedAt
                    ? {
                        startedAt: new Date(companionStartedAt).getTime(),
                        endedAt: companionDoneAt ? new Date(companionDoneAt).getTime() : null,
                      }
                    : undefined;
                const isCompliance = s.id === "compliance";
                return (
                  <div
                    key={s.id}
                    className="flex items-start gap-4 rounded-md px-3 py-2.5 transition-colors"
                    style={{
                      background: state === "active" ? `${meta.accent}10` : "transparent",
                    }}
                  >
                    <span
                      className="mt-0.5 inline-flex h-6 w-6 items-center justify-center rounded-full border shrink-0"
                      style={{
                        borderColor:
                          state === "done" ? LIME : state === "active" ? meta.accent : BORDER,
                        background: state === "done" ? `${LIME}22` : SURFACE,
                      }}
                    >
                      {state === "done" ? (
                        <Check className="h-3 w-3" style={{ color: LIME }} />
                      ) : state === "active" ? (
                        <Loader2 className="h-3 w-3 animate-spin" style={{ color: meta.accent }} />
                      ) : isCompliance ? (
                        <ShieldCheck className="h-3 w-3" style={{ color: MUTED }} />
                      ) : (
                        <span
                          className="text-[10px]"
                          style={{ fontFamily: MONO, color: MUTED }}
                        >
                          {i + 1}
                        </span>
                      )}
                    </span>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-baseline gap-2 flex-wrap">
                        <span
                          className="text-[13.5px]"
                          style={{
                            color: state === "pending" ? SUB : INK,
                            fontWeight: state === "active" ? 600 : 400,
                          }}
                        >
                          {s.label}
                        </span>
                        <span
                          className="text-[10.5px] px-1.5 py-0.5 rounded uppercase tracking-[0.18em]"
                          style={{
                            fontFamily: MONO,
                            color: isCompliance ? LIME : meta.accent,
                            border: `1px solid ${isCompliance ? LIME : meta.accent}55`,
                            background: isCompliance ? `${LIME}10` : `${meta.accent}10`,
                          }}
                        >
                          {s.tool}
                        </span>
                      </div>
                      <div
                        className="text-[11px] mt-1"
                        style={{ fontFamily: MONO, color: state === "pending" ? MUTED : SUB }}
                      >
                        {s.detail}
                      </div>
                    </div>
                    <span
                      className="text-[10.5px] shrink-0 mt-1.5 tabular-nums"
                      style={{
                        fontFamily: MONO,
                        color: state === "done" ? LIME : state === "active" ? meta.accent : MUTED,
                      }}
                    >
                      {formatStepElapsed(isCompanion ? companionEntry : stepTimes[i], state)}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="p-8" style={{ background: BG }}>
            <SectionLabel n="03" t="What you'll get" />
            <div
              className="mt-6 rounded-lg border p-6"
              style={{ borderColor: BORDER, background: SURFACE }}
            >
              <ul className="space-y-2.5 text-[13px] leading-[1.55]" style={{ color: INK }}>
                <li>
                  <strong className="font-semibold">DESIGN.md</strong>
                  <span style={{ color: SUB }}> — the site&apos;s colors, type, spacing and components, written so an AI coding tool can follow them.</span>
                </li>
                <li>
                  <strong className="font-semibold">Companion prompt</strong>
                  <span style={{ color: SUB }}> — instructions for Claude to build in this style. It finishes a minute or two after the DESIGN.md.</span>
                </li>
                <li>
                  <strong className="font-semibold">A private draft</strong>
                  <span style={{ color: SUB }}> — not listed in the library. Anyone you send the link to can open it. You decide whether to submit it to the library.</span>
                </li>
              </ul>
              <div
                className="mt-6 grid grid-cols-2 gap-4 text-[12px]"
                style={{ color: SUB }}
              >
                <Field label="source" value={host || "—"} />
                <Field label="type" value={meta.label} accent={meta.accent} />
                <Field label="status" value={status === "done" ? "private draft ready" : status === "running" ? "running" : status === "failed" ? "stopped" : "not started"} accent={status === "done" ? LIME : undefined} />
                <Field label="use" value="reference only" />
              </div>
            </div>
          </div>
        </div>

      </section>

    </>
  );
}

function UploadFields(props: {
  file: File | null;
  preview: string | null;
  onFile: (f: File | null) => void;
  preparing: boolean;
  originalBytes: number | null;
  brandName: string;
  onBrandName: (v: string) => void;
  status: "idle" | "running" | "done" | "failed";
  onSubmitButton: React.ReactNode;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const disabled = props.status === "running" || props.preparing;

  const accept = "image/png,image/jpeg,image/webp";

  // Show "12.4 MB → 0.8 MB" when we shrank the file, else just the size.
  const sizeLabel =
    props.file && props.originalBytes && props.originalBytes !== props.file.size
      ? `${formatBytes(props.originalBytes)} → ${formatBytes(props.file.size)}`
      : props.file
        ? formatBytes(props.file.size)
        : "";

  return (
    <div className="flex flex-col gap-3">
      <div
        onDragOver={(e) => {
          if (disabled) return;
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          if (disabled) return;
          e.preventDefault();
          setDragOver(false);
          const f = e.dataTransfer.files?.[0];
          if (f) props.onFile(f);
        }}
        onClick={() => !disabled && inputRef.current?.click()}
        role="button"
        aria-label="Upload screenshot"
        tabIndex={disabled ? -1 : 0}
        onKeyDown={(e) => {
          if (disabled) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            inputRef.current?.click();
          }
        }}
        className="rounded-xl border-2 border-dashed px-6 py-8 flex flex-col items-center justify-center gap-2 cursor-pointer transition-colors"
        style={{
          borderColor: dragOver ? INK : BORDER,
          background: dragOver ? SURFACE_2 : SURFACE,
          opacity: disabled ? 0.6 : 1,
        }}
      >
        <input
          ref={inputRef}
          type="file"
          accept={accept}
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0] ?? null;
            props.onFile(f);
          }}
          disabled={disabled}
        />
        {props.preparing ? (
          <div className="flex items-center gap-3 py-2" style={{ color: SUB }}>
            <Loader2 className="h-4 w-4 animate-spin" />
            <span className="text-[12.5px]">Optimizing screenshot…</span>
          </div>
        ) : props.file && props.preview ? (
          <div className="flex items-center gap-4 w-full">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={props.preview}
              alt={props.file.name}
              className="rounded-md border"
              style={{ borderColor: BORDER, maxHeight: 96, maxWidth: 160, objectFit: "cover" }}
            />
            <div className="flex-1 min-w-0">
              <div className="text-[12.5px] truncate" style={{ color: INK }}>
                {props.file.name}
              </div>
              <div className="text-[10.5px]" style={{ color: MUTED, fontFamily: MONO }}>
                {sizeLabel} · {props.file.type}
              </div>
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                props.onFile(null);
              }}
              className="h-7 w-7 rounded-full inline-flex items-center justify-center"
              style={{ background: SURFACE_2, color: SUB, border: `1px solid ${BORDER}` }}
              aria-label="Remove image"
              disabled={disabled}
            >
              <XIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : (
          <>
            <span
              className="inline-flex h-9 w-9 rounded-full items-center justify-center"
              style={{ background: SURFACE_2, color: INK, border: `1px solid ${BORDER_SOFT}` }}
            >
              <Upload className="h-4 w-4" />
            </span>
            <div className="text-[13.5px]" style={{ color: INK }}>
              Drop a screenshot or click to browse
            </div>
            <div className="text-[11px]" style={{ color: MUTED, fontFamily: MONO }}>
              PNG, JPEG, WebP — big screenshots are auto-optimized
            </div>
          </>
        )}
      </div>

      <div className="flex flex-col sm:flex-row gap-3 items-stretch">
        <input
          type="text"
          value={props.brandName}
          onChange={(e) => props.onBrandName(e.target.value)}
          placeholder="Brand name (e.g. Acme Design)"
          maxLength={120}
          className="flex-1 h-10 rounded-full border px-4 text-[13px] bg-transparent"
          style={{ color: INK, borderColor: BORDER, background: SURFACE }}
          disabled={disabled}
        />
        {props.onSubmitButton}
      </div>
    </div>
  );
}

function Field({ label, value, accent }: { label: string; value: string; accent?: string }) {
  return (
    <div>
      <div className="text-[10.5px] uppercase tracking-[0.22em]" style={{ fontFamily: MONO, color: MUTED }}>
        {label}
      </div>
      <div className="mt-1 flex items-baseline gap-2">
        <span className="text-[14px]" style={{ color: INK, fontFamily: MONO }}>
          {value}
        </span>
        {accent ? <span className="h-1.5 w-1.5 rounded-full" style={{ background: accent }} /> : null}
      </div>
    </div>
  );
}

/** Formats per-step elapsed time. Pending shows nothing, active shows
 * live counter, done shows actual measured duration. */
function formatStepElapsed(
  entry: { startedAt: number; endedAt: number | null } | undefined,
  state: "done" | "active" | "pending",
): string {
  if (state === "pending" || !entry) return "—";
  const end = entry.endedAt ?? Date.now();
  const seconds = (end - entry.startedAt) / 1000;
  return `${seconds.toFixed(1)}s`;
}

export default Generate;
