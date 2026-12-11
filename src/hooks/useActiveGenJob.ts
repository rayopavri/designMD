"use client";

import { useEffect, useState } from "react";
import { RUN_REPORTED_TIMEOUT_MS, STORED_RUN_MAX_AGE_MS } from "@/lib/generator/run-timing";

const STORAGE_KEY = "gen_job";
// Fired when the stored job changes in this tab, so the top-bar pill (mounted
// once in the root layout) picks up a run started or stopped after load.
const CHANGE_EVENT = "gen-job-change";
const POLL_MS = 3000;
const MAX_RETRY_MS = 15_000;
// A healthy run finishes in a few minutes (see run-timing.ts).
// MAX_AGE_MS gates cold page-load recovery from localStorage.
// MAX_POLL_MS stops an in-progress polling loop so it never runs forever.
const MAX_AGE_MS = STORED_RUN_MAX_AGE_MS;
const MAX_POLL_MS = RUN_REPORTED_TIMEOUT_MS;

export interface ActiveGenJob {
  jobId: string;
  /** The run ended (or we stopped waiting); /generate no longer watches it. */
  finished: boolean;
  url: string;
  status: "queued" | "running" | "completed" | "failed";
  currentStep: string | null;
  resultBundleSlug: string | null;
}

interface StoredJob {
  jobId: string;
  url: string;
  startedAt: number;
  /** Set once the run ended; the pill keeps its link until dismissed. */
  finishedAt?: number;
}

// A finished run's link stays in the top bar for a day unless dismissed.
const FINISHED_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export function markStoredJobFinished(jobId: string, notify = false): void {
  const entry = readStoredJob();
  if (!entry || entry.jobId !== jobId || entry.finishedAt) return;
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...entry, finishedAt: Date.now() }));
  if (notify) window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function saveActiveGenJob(jobId: string, url: string): void {
  if (typeof window === "undefined") return;
  const entry: StoredJob = { jobId, url, startedAt: Date.now() };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(entry));
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

/**
 * Forget the stored run. Only the given run is cleared: another tab may have
 * started a newer one in the meantime, and that one must survive.
 */
export function clearActiveGenJob(jobId: string): void {
  if (typeof window === "undefined") return;
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw == null) return;
  try {
    if ((JSON.parse(raw) as Partial<StoredJob>).jobId !== jobId) return;
  } catch {
    // Unreadable entry: clearing it is harmless.
  }
  localStorage.removeItem(STORAGE_KEY);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function readStoredJob(): StoredJob | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const entry = JSON.parse(raw) as StoredJob;
    if (!entry.jobId || !entry.url || !entry.startedAt) return null;
    const expired = entry.finishedAt
      ? Date.now() - entry.finishedAt > FINISHED_MAX_AGE_MS
      : Date.now() - entry.startedAt > MAX_AGE_MS;
    if (expired) {
      localStorage.removeItem(STORAGE_KEY);
      return null;
    }
    return entry;
  } catch {
    return null;
  }
}

/**
 * The top-bar pill's view of the stored run. `pausedForPage` is true on
 * /generate, which watches its own unfinished run: the pill then stays out of
 * the way and doesn't check the same run a second time.
 */
export function useActiveGenJob(pausedForPage = false): ActiveGenJob | null {
  const [job, setJob] = useState<ActiveGenJob | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const bump = () => setVersion((v) => v + 1);
    window.addEventListener(CHANGE_EVENT, bump);
    return () => window.removeEventListener(CHANGE_EVENT, bump);
  }, []);

  useEffect(() => {
    const stored = readStoredJob();
    if (!stored || (pausedForPage && !stored.finishedAt)) {
      setJob(null);
      return;
    }

    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;
    let failures = 0;
    // Back off while the status check keeps failing: 3s, 6s, 12s, then 15s.
    const retryLater = () => {
      failures += 1;
      const delay = Math.min(POLL_MS * 2 ** (failures - 1), MAX_RETRY_MS);
      if (!cancelled) timeoutId = setTimeout(poll, delay);
    };

    async function poll() {
      if (cancelled) return;

      // Client-side safety net: if the job has been running longer than
      // MAX_POLL_MS, give up regardless of what the server says. The server
      // also detects stuck rows via its own staleness check, but this ensures
      // the UI never loops forever even if both checks race.
      if (!stored!.finishedAt && Date.now() - stored!.startedAt > MAX_POLL_MS) {
        // Keep it, marked finished, so the "may still finish" link stays.
        markStoredJobFinished(stored!.jobId);
        setJob((prev) =>
          prev
            ? { ...prev, finished: true, status: "failed", currentStep: "Taking longer than usual, may still finish" }
            : null
        );
        return;
      }

      try {
        const res = await fetch(`/api/generate/${stored!.jobId}`);
        if (res.status === 404) {
          clearActiveGenJob(stored!.jobId);
          setJob(null);
          return;
        }
        if (!res.ok) {
          retryLater();
          return;
        }
        failures = 0;
        const data = (await res.json()) as {
          status: "queued" | "running" | "completed" | "failed";
          currentStep: string | null;
          resultBundleSlug: string | null;
        };
        const next: ActiveGenJob = {
          jobId: stored!.jobId,
          finished: Boolean(stored!.finishedAt) || data.status === "completed" || data.status === "failed",
          url: stored!.url,
          status: data.status,
          currentStep: data.currentStep,
          resultBundleSlug: data.resultBundleSlug,
        };
        setJob(next);
        if (data.status === "completed" || data.status === "failed") {
          // Keep it (marked finished) so the link survives page loads until
          // the person dismisses it.
          markStoredJobFinished(stored!.jobId);
          return;
        }
        if (!cancelled) timeoutId = setTimeout(poll, POLL_MS);
      } catch {
        retryLater();
      }
    }

    void poll();

    return () => {
      cancelled = true;
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, [version, pausedForPage]);

  return job;
}
