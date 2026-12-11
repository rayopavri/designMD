/**
 * Sign-in gate for a design skill's source files.
 *
 * Signed-out visitors may browse, generate and see the live preview, but the
 * full DESIGN.md, the companion prompt, copying and downloading need an
 * account. This module is the single place that decides what a signed-out
 * viewer receives: every public response (the server-rendered detail page,
 * GET /api/bundles/[slug], /library/[slug]/raw) goes through it.
 *
 * What a gated bundle keeps: all metadata, a short teaser (the first lines of
 * the DESIGN.md — its provenance header and opening tokens), and the parsed
 * preview tokens, so the token-rendered preview still works without the spec.
 *
 * No 'use client' and no server-only imports: pure functions, safe anywhere.
 */
import { parseDesignMd, type ParsedTokens } from '@/lib/ui-data/parse-design-md';

/** Lines of the DESIGN.md a signed-out visitor sees. */
export const GATE_TEASER_LINES = 20;

export interface GateFields {
  /** True when designMd holds only the teaser and the companion prompt is withheld. */
  gated?: boolean;
  /** Line count of the full DESIGN.md (gated bundles only). */
  designMdLineCount?: number;
  /** Tokens for the live preview, parsed from the full DESIGN.md (gated bundles only). */
  previewTokens?: ParsedTokens;
}

export function designMdTeaser(designMd: string, lines = GATE_TEASER_LINES): string {
  return designMd.split('\n').slice(0, lines).join('\n');
}

/**
 * Returns the bundle unchanged for a signed-in viewer. For a signed-out viewer
 * returns a copy with the DESIGN.md cut to the teaser, the companion prompt
 * emptied, and preview tokens attached.
 */
export function redactBundleForViewer<
  T extends { designMd: string | null; companionPrompt: string },
>(bundle: T, signedIn: boolean): T & GateFields {
  if (signedIn) return bundle;
  const full = bundle.designMd ?? '';
  return {
    ...bundle,
    designMd: full ? designMdTeaser(full) : bundle.designMd,
    companionPrompt: '',
    gated: true,
    designMdLineCount: full ? full.split('\n').length : 0,
    previewTokens: parseDesignMd(full),
  };
}
