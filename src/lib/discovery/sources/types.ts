/** One item a discovery source adapter hands to the fetch orchestrator. */
export interface RawCandidate {
  sourceId: string;
  sourceUrl: string;
  /** Source-specific JSON (title, scores, dates) kept for the classifier. */
  rawContent: string;
  authorHandle: string | null;
  authorUrl: string | null;
  /** SPDX id when the source knows it (GitHub repos), otherwise absent. */
  license?: string | null;
}
