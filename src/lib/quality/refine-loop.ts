/**
 * The evaluate → rewrite → re-evaluate loop. Dependencies are injected so the
 * control flow is testable without Jev, Gemini or the linter.
 *
 * Properties:
 * - never returns a worse document: a rewrite is kept only if it raises the
 *   score by MIN_GAIN and adds no lint errors;
 * - stops at the target score, on a plateau, after MAX_ROUNDS rewrites, or
 *   when the time left can't fit another rewrite.
 */
import type { QualityReport } from './evaluate-design-md';
import { planRepair, type RepairPlan } from './repair-design-md';

export const TARGET_SCORE = 90;
export const MIN_GAIN = 2;
export const MAX_ROUNDS = 3;

export interface RefineDeps {
  evaluate: (md: string) => Promise<QualityReport>;
  /** Runs the rewrite model on a plan and returns the full new document. */
  repair: (md: string, plan: RepairPlan) => Promise<string>;
  /** Lint error count (the official @google/design.md linter). */
  lintErrors: (md: string) => Promise<number>;
  now?: () => number;
}

export interface RoundLog {
  round: number;
  sections: string[];
  scoreBefore: number;
  scoreAfter: number | null;
  kept: boolean;
  reason: string;
  ms: number;
}

export interface RefineResult {
  md: string;
  report: QualityReport;
  initialScore: number;
  rounds: RoundLog[];
  stoppedBecause: string;
  changed: boolean;
}

export async function refineDesignMd(
  md: string,
  deps: RefineDeps,
  opts: { deadlineMs: number; roundBudgetMs: number; initialReport?: QualityReport },
): Promise<RefineResult> {
  const now = deps.now ?? Date.now;
  let best = { md, report: opts.initialReport ?? (await deps.evaluate(md)) };
  const initialScore = best.report.score;
  const baseErrors = await deps.lintErrors(md);
  const rounds: RoundLog[] = [];
  let stoppedBecause = 'max rounds';

  for (let round = 1; round <= MAX_ROUNDS; round++) {
    if (best.report.score >= TARGET_SCORE) {
      stoppedBecause = 'target reached';
      break;
    }
    if (opts.deadlineMs - now() < opts.roundBudgetMs) {
      stoppedBecause = 'out of time';
      break;
    }
    const plan = planRepair(best.md, best.report);
    if (plan.sections.length === 0) {
      stoppedBecause = 'nothing to fix';
      break;
    }
    const t0 = now();
    const log: RoundLog = {
      round,
      sections: plan.sections.map((s) => s.key),
      scoreBefore: best.report.score,
      scoreAfter: null,
      kept: false,
      reason: '',
      ms: 0,
    };
    rounds.push(log);
    try {
      const candidate = await deps.repair(best.md, plan);
      const errors = await deps.lintErrors(candidate);
      if (errors > baseErrors) {
        log.reason = `rewrite added ${errors - baseErrors} lint error(s)`;
      } else {
        const report = await deps.evaluate(candidate);
        log.scoreAfter = report.score;
        if (report.score >= best.report.score + MIN_GAIN) {
          best = { md: candidate, report };
          log.kept = true;
          log.reason = 'improved';
        } else {
          log.reason = 'no gain';
        }
      }
    } catch (err) {
      log.reason = `rewrite failed: ${err instanceof Error ? err.message.slice(0, 120) : 'error'}`;
    }
    log.ms = now() - t0;
    if (!log.kept) {
      stoppedBecause = log.reason;
      break;
    }
  }

  return { md: best.md, report: best.report, initialScore, rounds, stoppedBecause, changed: best.md !== md };
}
