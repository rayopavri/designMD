"use client";

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Check, Globe, Image as ImageIcon, Loader2, RefreshCw } from "lucide-react";
import {
  saveActiveGenJob,
  clearActiveGenJob,
  markStoredJobFinished,
  readStoredJob,
} from "@/hooks/useActiveGenJob";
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
import { ANON_FREE_RUNS, SIGNED_IN_RUNS_PER_HOUR } from "@/lib/rate-limit/config";
import {
  BUNDLE_STEPS_UPLOAD,
  BUNDLE_STEPS_URL,
  UPLOAD_JOB_PREFIX,
  formatStepElapsed,
  jobErrorCopy,
  type JobPollResult,
} from "./pipeline-copy";
import { Field, UploadFields } from "./UploadFields";
import { useJobPoller } from "./useJobPoller";
import { isTerminalStep } from "@/lib/generator/terminal-steps";
import { useStepTimer } from "./useStepTimer";
import { NETWORK_ERROR_MESSAGE, existingBundleMessage, rateLimitSignInPrompt, startErrorMessage } from "@/lib/generator/start-errors";

type Status = "idle" | "running" | "done" | "failed";

// The image types the server accepts (ALLOWED_UPLOAD_IMAGE_MIME_TYPES).
const UPLOADABLE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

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
  const { user, loading: authLoading } = useAuth();
  // Signed-out visitors choose before their first run: sign in, or spend the
  // one free try. True while that choice is on screen.
  const [anonChoice, setAnonChoice] = useState(false);
  // Set once they pick the free try, so the next click starts the run.
  const freeTryChosenRef = useRef(false);
  useEffect(() => {
    if (user) setAnonChoice(false);
  }, [user]);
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
  const [existingSlug, setExistingSlug] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [backgroundMsg, setBackgroundMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  // Public failure code from the job poll; drives the "upload instead" action.
  const [errorCode, setErrorCode] = useState<string | null>(null);
  // Status checks keep failing (offline, server busy): the run may be fine.
  const [unreachable, setUnreachable] = useState(false);
  const [companionStartedAt, setCompanionStartedAt] = useState<string | null>(null);
  const [companionDoneAt, setCompanionDoneAt] = useState<string | null>(null);
  // Source mode: 'url' uses the scrape pipeline; 'upload' takes a screenshot.
  const [bundleMode, setBundleMode] = useState<"url" | "upload">("url");
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadPreview, setUploadPreview] = useState<string | null>(null);
  const [brandName, setBrandName] = useState("");
  // Browser-side image prep: we downscale + re-encode large screenshots
  // before upload so they clear Vercel's ~4.5 MB request-body cap.
  const [preparing, setPreparing] = useState(false);
  const [origBytes, setOrigBytes] = useState<number | null>(null);

  const showJobRef = useRef<string | null | undefined>(undefined);
  // The run this tab is watching, so finishing or resetting it never clears a
  // run another tab stored since.
  const watchedJobRef = useRef<string | null>(null);
  // True while a run picked up from storage hasn't yet reported itself live.
  // If its first answer says it already ended, the pill shows it instead of
  // this page jumping to an old result.
  const reattachedRef = useRef(false);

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
      // Small PNG/JPEG/WebP files pass through as they are and big ones are
      // re-encoded; anything else (GIF, HEIC, BMP…) the server would refuse.
      if (!UPLOADABLE_TYPES.has(result.file.type)) {
        setValidation(
          result.didCompress
            ? "That image type isn't supported. Use a PNG, JPEG or WebP screenshot."
            : "We couldn't read that image. Save it as PNG or JPEG and try again.",
        );
        return;
      }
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

    // Signed-out visitors may run one free generation, but are asked first
    // whether they'd rather sign in (needsAnonChoice). The server enforces
    // the one-free-run limit per IP and answers 429 after it.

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
      if (needsAnonChoice()) return;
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

    if (needsAnonChoice()) return;
    stopPolling();
    setStatus("running");
    setStepIdx(0);
    setExistingSlug(null);
    setNoticeMsg(null);
    setErrorMsg(null);
    setErrorCode(null);

    void startBundleJob(site.url);
  }

  /** Shows the sign-in-or-free-try choice to a signed-out visitor who hasn't
   * picked yet. True means "stop here, the choice is on screen". */
  function needsAnonChoice(): boolean {
    if (user || authLoading || freeTryChosenRef.current) return false;
    setAnonChoice(true);
    return true;
  }

  function signInToGenerate() {
    setAnonChoice(false);
    // A typed address survives the sign-in redirect; a picked file can't.
    const returnTo =
      bundleMode === "url" && url.trim() ? `/generate?url=${encodeURIComponent(url.trim())}` : "/generate";
    openAuthModal(returnTo, "Sign up or sign in to generate. You'll get the full DESIGN.md and companion prompt.");
  }

  function chooseFreeTry() {
    freeTryChosenRef.current = true;
    setAnonChoice(false);
    start();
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
      watchJob(body.jobId);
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
      watchJob(body.jobId);
    } catch (err) {
      setErrorMsg(NETWORK_ERROR_MESSAGE);
      setStatus("failed");
    }
  }

  // The short "Done" pause before opening the result. Cancelled by reset and
  // on leaving the page, so it can't pull someone away from what they did next.
  const redirectTimerRef = useRef<number | null>(null);
  function cancelRedirect() {
    if (redirectTimerRef.current !== null) {
      clearTimeout(redirectTimerRef.current);
      redirectTimerRef.current = null;
    }
  }
  useEffect(() => cancelRedirect, []);

  // A run that had already ended before this visit: hand it to the pill.
  function handOffEndedRun(jobId: string) {
    markStoredJobFinished(jobId, true);
    reset({ keepJob: true });
  }

  const poller = useJobPoller({
    onUpdate: (job) => {
      if (job.status === "queued" || job.status === "running") reattachedRef.current = false;
      applyJobUpdate(job);
    },
    onCompleted: (job) => {
      if (reattachedRef.current) return handOffEndedRun(job.jobId);
      clearActiveGenJob(job.jobId);
      setStatus("done");
      // Redirect straight to the bundle's library detail page. The
      // library page loads its own data and handles all statuses
      // (pending_review, personal, published) with the appropriate
      // banner. Brief delay lets the user see the "Done" state.
      if (job.resultBundleSlug) {
        const slug = job.resultBundleSlug;
        redirectTimerRef.current = window.setTimeout(() => {
          redirectTimerRef.current = null;
          navigate(`/library/${slug}`);
        }, 600);
      }
    },
    onFailed: (job) => {
      if (reattachedRef.current) return handOffEndedRun(job.jobId);
      clearActiveGenJob(job.jobId);
      setErrorCode(job.errorMessage ?? null);
      setErrorMsg(jobErrorCopy(job.errorMessage).message);
      setStatus("failed");
    },
    onMissing: () => {
      setErrorCode("job_missing");
      setErrorMsg(jobErrorCopy("job_missing").message);
      setStatus("failed");
    },
    onReachability: setUnreachable,
    onGiveUp: () => {
      // Keep the stored run: the pill can still pick it up later.
      setUnreachable(false);
      setErrorCode("unreachable");
      setErrorMsg(jobErrorCopy("unreachable").message);
      setStatus("failed");
    },
  });
  const stopPolling = poller.stop;

  function watchJob(jobId: string, reattached = false) {
    watchedJobRef.current = jobId;
    reattachedRef.current = reattached;
    poller.poll(jobId);
  }

  // On mount, check if there's an active generation job from a previous
  // page visit and reconnect to it so the user doesn't lose progress.
  useEffect(() => {
    const stored = readStoredJob();
    // The top-bar pill's "Stopped · see why" link asks for one ended run by id.
    // Read once into a ref: the address is tidied below, and React may run
    // this effect twice in development.
    if (showJobRef.current === undefined) {
      showJobRef.current = new URLSearchParams(window.location.search).get("show");
    }
    const asked = showJobRef.current;
    if (asked && window.location.search) window.history.replaceState(null, "", window.location.pathname);
    // Otherwise a run that already ended is shown by the pill (with its link);
    // reopening it here would bounce a new visit to the old result.
    if (!stored || (stored.finishedAt && stored.jobId !== asked)) return;
    if (stored.url.startsWith(UPLOAD_JOB_PREFIX)) {
      setBundleMode("upload");
      setBrandName(stored.url.slice(UPLOAD_JOB_PREFIX.length));
    } else {
      setUrl(stored.url);
    }
    setStatus("running");
    setStepIdx(0);
    watchJob(stored.jobId, stored.jobId !== asked);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function applyJobUpdate(job: JobPollResult) {
    if (job.companionStartedAt) setCompanionStartedAt(job.companionStartedAt);
    if (job.companionDoneAt) setCompanionDoneAt(job.companionDoneAt);
    const step = job.currentStep;
    if (!step) return;
    if (isTerminalStep(step)) {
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
        ? "This keeps running in the background. Its progress shows in the top bar on other pages, and it will appear in Your DESIGN.md files when it's done."
        : "This keeps running in the background. Its progress shows in the top bar on other pages, with a link to the result when it's done.",
    );
  }

  function reset({ keepJob = false }: { keepJob?: boolean } = {}) {
    stopPolling();
    cancelRedirect();
    if (!keepJob && watchedJobRef.current) clearActiveGenJob(watchedJobRef.current);
    watchedJobRef.current = null;
    reattachedRef.current = false;
    setUnreachable(false);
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

  const { stepTimes, elapsedMs } = useStepTimer(stepIdx, steps.length, status === "running");

  return (
    <>
      <section className="border-b" style={{ borderColor: BORDER_SOFT }}>
        <div className="mx-auto max-w-3xl px-6 lg:px-8 pt-20 pb-12 text-center">
          <h1 className="text-[44px] sm:text-[56px] leading-[1.02] font-medium tracking-[-0.022em]">
            Paste a URL, get a DESIGN.md in about a minute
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
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        disabled
                        className="h-10 rounded-full px-5 text-[12.5px] font-medium inline-flex items-center justify-center gap-2"
                        style={{ background: INK, color: INK_ON_LIGHT }}
                      >
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        Generating
                      </button>
                      <button
                        type="button"
                        onClick={stopWatching}
                        className="h-10 rounded-full px-3 text-[12px]"
                        style={{ color: SUB }}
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
                  aria-label="Website address"
                  placeholder="Website address, like stripe.com"
                  className="flex-1 h-9 bg-transparent text-[13.5px] px-1 min-w-0"
                  style={{ color: INK }}
                  disabled={status === "running"}
                />
                {status === "idle" ? (
                  <button
                    type="submit"
                    disabled={!url.trim()}
                    className="h-9 rounded-full px-5 text-[12.5px] font-medium inline-flex items-center gap-2 disabled:opacity-50"
                    style={{ background: INK, color: INK_ON_LIGHT }}
                  >
                    Generate <span style={{ color: MUTED }}>⏎</span>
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
                  className="h-9 rounded-full px-3 text-[12px]"
                  style={{ color: SUB }}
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
              className="mt-4 inline-flex items-center gap-2 rounded-md border px-3 py-1.5 text-[12px]"
              style={{ borderColor: PEACH, background: `${PEACH}10`, color: INK }}
            >
              {validation}
            </div>
          ) : null}

          {anonChoice && status === "idle" ? (
            <div
              role="group"
              aria-labelledby="anon-choice-title"
              className="mt-4 max-w-2xl rounded-lg border p-4 text-left"
              style={{ borderColor: BORDER, background: SURFACE }}
            >
              <div id="anon-choice-title" className="text-[13px] font-medium" style={{ color: INK }}>
                Sign up free to get the whole design skill
              </div>
              <p className="mt-1 text-[12px] leading-[1.6]" style={{ color: SUB }}>
                With an account you can read and download the full DESIGN.md and companion prompt, keep your
                design skills, and run {SIGNED_IN_RUNS_PER_HOUR} generations an hour. Without one you get{" "}
                {ANON_FREE_RUNS} free try that shows a preview only. After that you&apos;ll need to sign in.
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  autoFocus
                  onClick={signInToGenerate}
                  className="h-9 rounded-full px-4 text-[12.5px] font-medium"
                  style={{ background: INK, color: INK_ON_LIGHT }}
                >
                  Sign up or sign in
                </button>
                <button
                  type="button"
                  onClick={chooseFreeTry}
                  className="h-9 rounded-full px-4 text-[12.5px] border"
                  style={{ borderColor: BORDER, color: SUB, background: SURFACE_2 }}
                >
                  Use my free try
                </button>
              </div>
            </div>
          ) : null}

          {status === "running" && unreachable ? (
            <div
              role="status"
              className="mt-4 inline-flex items-center gap-2 rounded-md border px-3 py-1.5 text-[12px] max-w-2xl text-left"
              style={{ borderColor: PEACH, background: `${PEACH}10`, color: INK }}
            >
              Can&apos;t reach UIUXskills right now, still trying. Your run keeps going on our side.
            </div>
          ) : null}

          {status === "failed" && errorMsg ? (
            <div
              role="alert"
              className="mt-4 inline-flex items-center gap-2 rounded-md border px-3 py-1.5 text-[12px] max-w-2xl text-left"
              style={{ borderColor: PEACH, background: `${PEACH}10`, color: INK }}
            >
              <span className="shrink-0 whitespace-nowrap" style={{ color: PEACH }}>
                {jobErrorCopy(errorCode).label}
              </span>
              <span>{errorMsg}</span>
              {errorCode && jobErrorCopy(errorCode).screenshot && bundleMode === "url" ? (
                <button
                  type="button"
                  onClick={() => {
                    // Start the upload from a clean slate: no leftover steps
                    // or timings from the failed URL run.
                    reset();
                    setBundleMode("upload");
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
            <div role="status" className="mt-4 text-[12px] leading-[1.6]" style={{ color: SUB }}>
              {backgroundMsg}{" "}
              {user ? (
                <a href="/account/bundles" className="underline underline-offset-4" style={{ color: INK }}>
                  Your DESIGN.md files
                </a>
              ) : null}
            </div>
          ) : null}

          {existingSlug ? (
            <div className="mt-4 inline-flex items-center gap-2 text-[12px]" style={{ color: SUB }}>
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

          <div className="mt-4 text-[12px]" style={{ color: MUTED }}>
            {status === "idle"
              ? `${ANON_FREE_RUNS} free run · preview without an account · sign in free to read and download the files · ${SIGNED_IN_RUNS_PER_HOUR} runs an hour signed in`
              : status === "running"
              ? `${(elapsedMs / 1000).toFixed(1)}s · step ${stepIdx + 1} of ${steps.length} · ${steps[Math.max(0, Math.min(stepIdx, steps.length - 1))]?.label ?? "starting"}`
              : status === "failed"
              ? errorCode ? jobErrorCopy(errorCode).footer : "couldn't start · see the message above"
              : `done · ${(elapsedMs / 1000).toFixed(1)}s · opening design skill…`}
          </div>
        </div>
      </section>

      {/* Pipeline + Preview */}
      <section className="mx-auto max-w-6xl px-6 lg:px-8 py-16">
        <div
          className="grid grid-cols-1 lg:grid-cols-2 gap-px rounded-xl overflow-hidden border"
          style={{ background: BORDER, borderColor: BORDER }}
        >
          <div className="p-8" style={{ background: BG }}>
            <h2 className="text-[15px] font-medium" style={{ color: INK }}>{meta.label} pipeline</h2>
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
                      ) : (
                        <span
                          className="text-[12px]"
                          style={{ color: MUTED }}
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
                          className="text-[12px] px-1.5 py-0.5 rounded font-medium"
                          style={{
                            color: meta.accent,
                            border: `1px solid ${meta.accent}55`,
                            background: `${meta.accent}10`,
                          }}
                        >
                          {s.tool}
                        </span>
                      </div>
                      <div
                        className="text-[12px] mt-1"
                        style={{ color: state === "pending" ? MUTED : SUB }}
                      >
                        {s.detail}
                      </div>
                    </div>
                    <span
                      className="text-[12px] shrink-0 mt-1.5 tabular-nums"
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
            <h2 className="text-[15px] font-medium" style={{ color: INK }}>What you&apos;ll get</h2>
            <div className="mt-6">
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
                <Field label="status" value={status === "done" ? "private draft ready" : status === "running" ? "running" : status === "failed" ? "stopped" : "not started"} accent={status === "done" ? LIME : undefined} />
              </div>
            </div>
          </div>
        </div>

      </section>

    </>
  );
}



export default Generate;
