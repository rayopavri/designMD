/**
 * Transient pipeline inputs handed from Phase 1 (scrape + extract) to Phase 2
 * (author DESIGN.md) and Phase 3 (companion prompt).
 *
 * Persisted on `generation_jobs.phase_payload` (jsonb) so the later workers
 * receive only a thin `{ jobId }` message and hydrate the rest from the DB.
 * This keeps queue messages tiny (no 1MB cap risk) and — crucially — lets the
 * supervisor RESUME a stalled job by re-enqueuing its current phase: the inputs
 * are already durable, so a resume is never a re-scrape.
 *
 * Only fields NOT already on the generation_jobs row live here. Everything else
 * (url, batchId, autoPublish, targetBundleId) is read from the row directly.
 */
import { z } from 'zod';
import { sanitizeBusinessProfile, type BusinessProfile } from '@/lib/ai/business-profile';
import type { ExtractedBrand } from '@/lib/ai/gemini';
import type { TokenChange } from '@/lib/quality/verify-tokens';
import type { AuthorFacts } from '@/lib/generator/measure-analysis';

export interface AuthorPhasePayload {
  /** Draft bundle written by Phase 1 (new insert, or the re-run target). */
  bundleId: string;
  /** Structured brand tokens from Gemini extraction. */
  brand: ExtractedBrand;
  /** Page text, trimmed to PHASE_2_MARKDOWN_CAP, for the authoring prompt. */
  scrapedMarkdown: string;
  /** Design-style slugs (mirrors brand.designStyles) for the companion worker. */
  designStyles: string[];
  /** Editor feedback for a re-run; null for fresh jobs. Ephemeral to the run. */
  userFeedback: string | null;
  /** Where the tokens came from, recorded in the DESIGN.md header. Optional
   *  so payloads written before this field existed still parse. */
  source?: { kind: 'url' | 'upload'; capturedUrl: string | null; language?: string | null };
  /** Re-runs only: the new extraction's card fields (palette, colour, logo…),
   *  applied together with the new DESIGN.md once authoring succeeds, so a
   *  failed re-run leaves the previous version whole. */
  rerunBundleFields?: RerunBundleFields;
  /** Gate 1: tokens Jev corrected against the screenshot (already applied to
   *  `brand`), kept for the reviewer-facing quality report. */
  tokenCheck?: { model: string; changes: TokenChange[] };
  /** Gate 0: present when Jev found the first screenshot was not the real
   *  page. `ready` is whether a frame from the second capture replaced it. */
  screenshotCheck?: ScreenshotCheck;
  /** Facts measured in the live browser for the author (copy, accessibility,
   *  motion, breakpoints, absences). Absent for uploads and failed measurements. */
  measuredFacts?: AuthorFacts;
}

export interface ScreenshotCheck {
  model: string;
  /** What Jev saw in the first capture (loading, blank, notice, covered). */
  firstCapture: string | null;
  /** Jev's probability that the first capture showed the page. */
  p: number;
  ready: boolean;
  /** Frames taken by the second capture, and the one picked (1-based). */
  frames?: number;
  pickedFrame?: number;
  /** The picker's few words on the chosen frame, or on why none worked. */
  shows?: string;
  /** Gates the live capture cleared, in words ("age check, cookie banner"). */
  gates?: string;
  /** Why no second capture ran. */
  skipped?: string;
}

export interface RerunBundleFields {
  designStyle: string[];
  compatibleTools: string[];
  /** Null for upload-mode skills (no page). */
  sourceUrl: string | null;
  sourceUrlNormalized: string | null;
  sourceDomain: string | null;
  authorName: string;
  paletteColors: string[];
  brandLogoUrl: string | null;
  brandInitial: string | null;
  brandColor: string | null;
  /** Only when the re-run extracted one; an older profile is kept otherwise. */
  businessProfile?: BusinessProfile;
}

// The payload is our own serialized object round-tripping through our own DB,
// so we validate only the envelope (presence + scalar shapes) and trust the
// nested brand object rather than re-deriving the full Gemini schema here.
const AuthorPhasePayloadSchema = z.object({
  bundleId: z.string().uuid(),
  brand: z.object({}).passthrough(),
  scrapedMarkdown: z.string(),
  designStyles: z.array(z.string()),
  userFeedback: z.string().nullable(),
  source: z
    .object({
      kind: z.enum(['url', 'upload']),
      capturedUrl: z.string().nullable(),
      language: z.string().nullable().optional(),
    })
    .optional(),
  rerunBundleFields: z
    .object({
      designStyle: z.array(z.string()),
      compatibleTools: z.array(z.string()),
      sourceUrl: z.string().nullable(),
      sourceUrlNormalized: z.string().nullable(),
      sourceDomain: z.string().nullable(),
      authorName: z.string(),
      paletteColors: z.array(z.string()),
      brandLogoUrl: z.string().nullable(),
      brandInitial: z.string().nullable(),
      brandColor: z.string().nullable(),
      businessProfile: z
        .unknown()
        .transform((v) => sanitizeBusinessProfile(v) ?? undefined)
        .optional(),
    })
    .optional(),
  tokenCheck: z
    .object({ model: z.string(), changes: z.array(z.object({ kind: z.string() }).passthrough()) })
    .optional(),
  screenshotCheck: z
    .object({
      model: z.string(),
      firstCapture: z.string().nullable(),
      p: z.number(),
      ready: z.boolean(),
      frames: z.number().optional(),
      pickedFrame: z.number().optional(),
      shows: z.string().optional(),
      gates: z.string().optional(),
      skipped: z.string().optional(),
    })
    .optional(),
  // Our own computed object; only the envelope is checked, like `brand`.
  measuredFacts: z.object({ absent: z.array(z.string()) }).passthrough().optional(),
});

/**
 * Validate + type a `phase_payload` value read back from the DB. Throws a clear
 * error when the payload is missing or malformed so a worker fails loudly
 * (and the supervisor can reap it) instead of dereferencing undefined.
 */
export function parseAuthorPhasePayload(value: unknown): AuthorPhasePayload {
  const parsed = AuthorPhasePayloadSchema.parse(value);
  return {
    bundleId: parsed.bundleId,
    // Double-cast through unknown: the schema validates only the envelope
    // (we trust the nested brand, see above), and TS won't narrow a loose
    // passthrough object straight to ExtractedBrand.
    brand: parsed.brand as unknown as ExtractedBrand,
    scrapedMarkdown: parsed.scrapedMarkdown,
    designStyles: parsed.designStyles,
    userFeedback: parsed.userFeedback,
    source: parsed.source,
    rerunBundleFields: parsed.rerunBundleFields,
    tokenCheck: parsed.tokenCheck as AuthorPhasePayload['tokenCheck'],
    ...(parsed.screenshotCheck ? { screenshotCheck: parsed.screenshotCheck } : {}),
    ...(parsed.measuredFacts ? { measuredFacts: parsed.measuredFacts as unknown as AuthorFacts } : {}),
  };
}
