/**
 * The `currentStep` a finished generation job ends on. The server writes
 * them (author-design-md.ts) and the client reads them (/generate and the
 * admin re-run progress), so both import this one list. No server imports:
 * this file is bundled into client code.
 */
export const TERMINAL_STEPS = [
  'published', // bulk upload, cleared the auto-publish bar
  'held_for_review', // bulk upload, below the bar: waits for an editor
  'ready_for_review', // a strong draft (the owner can submit it)
  'held_as_draft', // a draft that stays private
  'rerun_complete', // a re-run of an existing design skill
  'done_unchecked', // saved, but the quality checks could not run
] as const;

export type TerminalStep = (typeof TERMINAL_STEPS)[number];

export function isTerminalStep(step: string | null | undefined): step is TerminalStep {
  return step != null && (TERMINAL_STEPS as readonly string[]).includes(step);
}
