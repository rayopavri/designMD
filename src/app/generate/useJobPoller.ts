"use client";

/**
 * Polls GET /api/generate/[id] every 2s until the run completes or fails.
 * The page supplies what to do with each answer; the latest handlers are
 * always used. Polling stops on unmount.
 */
import { useEffect, useRef } from "react";
import type { JobPollResult } from "./pipeline-copy";

const POLL_MS = 2000;

export type JobPollHandlers = {
  /** Every successful poll, before completed/failed are handled. */
  onUpdate: (job: JobPollResult) => void;
  onCompleted: (job: JobPollResult) => void;
  onFailed: (job: JobPollResult) => void;
  /** The job no longer exists (404). */
  onMissing: () => void;
  /** A poll threw; polling carries on. */
  onError: (message: string) => void;
};

export function useJobPoller(handlers: JobPollHandlers) {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const timerRef = useRef<number | null>(null);

  function stop() {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }

  function schedule(id: string) {
    timerRef.current = window.setTimeout(() => poll(id), POLL_MS);
  }

  function poll(id: string) {
    const tick = async () => {
      const h = handlersRef.current;
      try {
        const res = await fetch(`/api/generate/${id}`);
        if (!res.ok) {
          if (res.status === 404) {
            h.onMissing();
            return;
          }
          // Transient — try again on the next tick.
          schedule(id);
          return;
        }
        const job = (await res.json()) as JobPollResult;
        h.onUpdate(job);
        if (job.status === "completed") {
          h.onCompleted(job);
          return;
        }
        if (job.status === "failed") {
          h.onFailed(job);
          return;
        }
        schedule(id);
      } catch (err) {
        h.onError(err instanceof Error ? err.message : "Polling error");
        schedule(id);
      }
    };
    void tick();
  }

  useEffect(() => stop, []);

  return { poll, stop };
}
