"use client";

/**
 * Real per-step timings for the /generate pipeline view. Each time stepIdx
 * advances, the previous step is closed and the new one opened; stepIdx -1
 * resets. While the run is going the view re-renders every 250ms so the
 * active step's counter ticks smoothly.
 */
import { useEffect, useState } from "react";

export type StepTime = { startedAt: number; endedAt: number | null };

export function useStepTimer(stepIdx: number, stepCount: number, running: boolean) {
  const [stepTimes, setStepTimes] = useState<StepTime[]>([]);
  const [, setTick] = useState(0);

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
      // Open the current step. Past the end means the pipeline finished:
      // close the last step.
      if (stepIdx >= stepCount) {
        const last = stepCount - 1;
        if (next[last] && next[last].endedAt === null) {
          next[last] = { ...next[last], endedAt: now };
        }
      } else if (!next[stepIdx]) {
        next[stepIdx] = { startedAt: now, endedAt: null };
      }
      return next;
    });
  }, [stepIdx, stepCount]);

  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => setTick((t) => t + 1), 250);
    return () => clearInterval(id);
  }, [running]);

  // Total real elapsed across all steps so far (live for the active step).
  let elapsedMs = 0;
  const first = stepTimes[0]?.startedAt;
  if (first) {
    const lastEnd =
      stepTimes[stepTimes.length - 1]?.endedAt ??
      (running ? Date.now() : stepTimes[stepTimes.length - 1]?.startedAt ?? first);
    elapsedMs = Math.max(0, lastEnd - first);
  }

  return { stepTimes, elapsedMs };
}
