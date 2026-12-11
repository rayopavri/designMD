"use client";

/**
 * Polls GET /api/generate/[id] every 2s until the run completes or fails.
 * The page supplies what to do with each answer; the latest handlers are
 * always used. stop() (and unmount) also cancels a check already on its way:
 * its answer is ignored, so a run the person stopped watching can never
 * redirect them or clear a newer run later.
 */
import { useEffect, useRef } from "react";
import type { JobPollResult } from "./pipeline-copy";

const POLL_MS = 2000;
// After failed checks, wait longer each time (4s, 8s, then 15s) instead of
// hammering a struggling server every 2s.
const MAX_BACKOFF_MS = 15_000;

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
  // Bumped by stop(); a check started under an older value is stale.
  const generationRef = useRef(0);
  const failuresRef = useRef(0);

  function stop() {
    generationRef.current += 1;
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }

  function schedule(id: string, generation: number, failed = false) {
    if (generation !== generationRef.current) return;
    failuresRef.current = failed ? failuresRef.current + 1 : 0;
    const delay = failed ? Math.min(POLL_MS * 2 ** failuresRef.current, MAX_BACKOFF_MS) : POLL_MS;
    timerRef.current = window.setTimeout(() => void tick(id, generation), delay);
  }

  /** Start following a run (stops following any other one first). */
  function poll(id: string) {
    stop();
    failuresRef.current = 0;
    void tick(id, generationRef.current);
  }

  async function tick(id: string, generation: number) {
    const live = () => generation === generationRef.current;
    if (!live()) return;
    const h = handlersRef.current;
    try {
      const res = await fetch(`/api/generate/${id}`);
      if (!live()) return;
      if (!res.ok) {
        if (res.status === 404) {
          h.onMissing();
          return;
        }
        // Transient — try again, a little later each time.
        schedule(id, generation, true);
        return;
      }
      const job = (await res.json()) as JobPollResult;
      if (!live()) return;
      h.onUpdate(job);
      if (job.status === "completed") {
        h.onCompleted(job);
        return;
      }
      if (job.status === "failed") {
        h.onFailed(job);
        return;
      }
      schedule(id, generation);
    } catch (err) {
      if (!live()) return;
      h.onError(err instanceof Error ? err.message : "Polling error");
      schedule(id, generation, true);
    }
  }

  useEffect(() => stop, []);

  return { poll, stop };
}
