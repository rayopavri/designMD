"use client";

import { ChevronRight, Download, Heart } from "lucide-react";
import { BrandLogo } from "@/components/ui/BrandLogo";
import { VoteWidget } from "@/components/ui/VoteWidget";
import { AttributionRow } from "@/components/ui/AttributionRow";
import {
  BORDER,
  INK,
  INK_ON_LIGHT,
  LIME,
  MONO,
  MUTED,
  SUB,
  SURFACE,
  SURFACE_2,
  VIOLET,
} from "@/lib/ui-data/tokens";
import { TOOLS, toolLabel, type ToolId } from "@/lib/ui-data/toolPref";
import { type BundleItem } from "@/lib/ui-data/items";
import { isEnglish, languageName, type ParsedProvenance } from "@/lib/ai/provenance";

function formatGeneratedDate(isoDate: string | null): string | null {
  if (!isoDate) return null;
  const date = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

function shortAddress(url: string): string {
  return url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/+$/, "");
}

/**
 * Where this DESIGN.md came from and how much of it was seen versus guessed,
 * read from the provenance header the pipeline writes into the file.
 */
function ProvenanceLine({ provenance }: { provenance: ParsedProvenance }) {
  const date = formatGeneratedDate(provenance.generated);
  const source =
    provenance.kind === "upload"
      ? "an uploaded screenshot"
      : provenance.sourceUrl
        ? shortAddress(provenance.sourceUrl)
        : null;
  const inferred =
    provenance.tokensRated != null && provenance.tokensObserved != null
      ? provenance.tokensRated - provenance.tokensObserved
      : null;

  return (
    <div className="mt-2 space-y-0.5 text-[12px] leading-relaxed" style={{ color: MUTED }}>
      <div>
        Generated{date ? ` ${date}` : ""}
        {source ? ` from ${source}` : ""}
        {provenance.capturedUrl ? ` (page loaded as ${shortAddress(provenance.capturedUrl)})` : ""}
        {provenance.language && !isEnglish(provenance.language)
          ? ` · page in ${languageName(provenance.language)}`
          : ""}
      </div>
      {provenance.tokensRated ? (
        <div>
          <span style={{ color: INK }}>
            {provenance.tokensObserved} of {provenance.tokensRated}
          </span>{" "}
          {provenance.measured ? "tokens measured in the rendered page" : "tokens seen on the page"}
          {inferred ? ` · ${inferred} inferred (best guesses to check)` : ""}
        </div>
      ) : null}
    </div>
  );
}

function hostnameSafe(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url.startsWith("http") ? url : `https://${url}`).hostname;
  } catch {
    return null;
  }
}

/**
 * The right-hand card that holds every action and fact about the bundle:
 * identity (name, brand, version), description + tags, a compact stats strip,
 * the two source files with copy + zip, the tool picker + install CTA, save,
 * and the vote widget. The hero visual sits to its left.
 */
export function ActionsCard({
  item,
  slug,
  tool,
  setTool,
  onUse,
  onZip,
  zipping,
  isSaved,
  savePending,
  toggleFavorite,
  signedIn,
  gated,
}: {
  item: BundleItem;
  slug: string;
  tool: ToolId;
  setTool: (t: ToolId) => void;
  onUse: () => void;
  onZip: () => void;
  zipping: boolean;
  isSaved: boolean;
  savePending: boolean;
  toggleFavorite: () => void;
  signedIn: boolean;
  /** Signed out: the buttons ask for sign-in instead of copying/downloading. */
  gated: boolean;
}) {
  const bundle = item.bundle;

  return (
    <aside className="w-full lg:w-[28%] lg:shrink-0 lg:overflow-hidden">
      <div className="rounded-xl border p-4" style={{ borderColor: BORDER, background: SURFACE }}>

        {/* ── Top: identity + meta ── */}
        <div>
          <div className="flex items-start justify-between gap-3">
            <h1 className="text-[24px] leading-[1.05] font-medium tracking-[-0.018em] min-w-0">
              {bundle.name}
            </h1>
            {bundle.brandLogoUrl && (
              <BrandLogo
                src={bundle.brandLogoUrl}
                fallbackDomain={hostnameSafe(bundle.brandLogoUrl)}
                size={40}
              />
            )}
          </div>

          {bundle.tags.length > 0 && (
            <div className="mt-3 flex items-center gap-1.5 flex-wrap">
              {bundle.tags.map((t) => (
                <span
                  key={t}
                  className="inline-flex items-center gap-1 text-[12px] px-2 py-0.5 rounded-full"
                  style={{
                    background: SURFACE_2,
                    border: `1px solid ${BORDER}`,
                    color: SUB,
                    
                  }}
                >
                  {t}
                </span>
              ))}
            </div>
          )}

          <div className="mt-3">
            <AttributionRow attr={item.attribution} />
          </div>

          {bundle.provenance ? <ProvenanceLine provenance={bundle.provenance} /> : null}

          {/* Quality score — bordered top + bottom */}
          <div
            className="mt-3 py-3 border-t border-b text-[12px]"
            style={{ borderColor: BORDER, color: MUTED }}
          >
            <div className="flex items-baseline justify-between gap-3">
              <span>
                Score <span className="tabular" style={{ color: INK }}>{bundle.coverage}/100</span>
              </span>
              <span>v{bundle.version} · {item.updatedAgo}</span>
            </div>
            {/* A tap-to-open note, not a title tooltip: touch screens and
                keyboards never show a title. */}
            <details className="mt-1 group">
              <summary className="inline-block cursor-pointer list-none underline decoration-dotted underline-offset-2 [&::-webkit-details-marker]:hidden">
                Scores usability, not accuracy
              </summary>
              <p className="mt-2 leading-[1.55]" style={{ color: SUB }}>
                An automated check of how concrete and usable each section of this DESIGN.md is:
                components with their states, rules tied to tokens, spacing and type roles. It
                doesn&apos;t measure how closely the file matches the live site, so check it against
                the source.
              </p>
            </details>
          </div>
        </div>

        {/* ── Tool picker + CTAs + save ── */}
        <div className="mt-5">
          <div className="mb-3">
            <div
              className="text-[12px] mb-2 font-medium"
              style={{ color: MUTED }}
            >
              Pick your tool
            </div>
            <div
              // Two by two on the narrowest phones, where four pills don't fit on one line.
              className="grid grid-cols-2 gap-1 w-full rounded-2xl border p-1 min-[360px]:flex min-[360px]:items-center min-[360px]:gap-0 min-[360px]:rounded-full"
              style={{ borderColor: BORDER, background: SURFACE }}
            >
              {TOOLS.map((t) => {
                const active = tool === t.id;
                return (
                  <button
                    key={t.id}
                    onClick={() => setTool(t.id)}
                    className="h-6 flex-auto px-2 rounded-full text-[12px] font-medium whitespace-nowrap transition-colors"
                    style={{
                      background: active ? INK : "transparent",
                      color: active ? INK_ON_LIGHT : SUB,
                    }}
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <button
              onClick={onUse}
              className="h-10 rounded-full px-5 text-[12.5px] font-medium inline-flex items-center justify-center gap-2"
              style={{
                background: INK,
                color: INK_ON_LIGHT,
              }}
            >
              {gated && !signedIn ? `Sign in to use in ${toolLabel(tool)}` : `Use in ${toolLabel(tool)}`}
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={onZip}
              disabled={zipping}
              className="h-8 rounded-full border inline-flex items-center justify-center gap-1.5 px-4 text-[12px] transition-opacity hover:opacity-80"
              style={{
                borderColor: BORDER,
                color: SUB,
                opacity: zipping ? 0.5 : 1,
                cursor: zipping ? "not-allowed" : "pointer",
              }}
            >
              <Download className="h-3 w-3" />
              {zipping ? "preparing…" : gated && !signedIn ? "Sign in to download .zip" : "Download .zip"}
            </button>
          </div>

          <div className="mt-3 pt-3 border-t flex items-center justify-between" style={{ borderColor: BORDER }}>
            <button
              onClick={toggleFavorite}
              disabled={savePending}
              title={signedIn ? (isSaved ? "Remove from favorites" : "Save to favorites") : "Sign in to save"}
              className="inline-flex items-center gap-1.5 text-[12px] transition-colors"
              style={{ color: isSaved ? LIME : SUB, opacity: savePending ? 0.6 : 1 }}
            >
              <Heart
                className="h-3 w-3"
                style={{ fill: isSaved ? LIME : "none", stroke: isSaved ? LIME : "currentColor" }}
              />
              {isSaved ? "Saved" : "Save"}
            </button>
            <VoteWidget
              bundleSlug={slug}
              initialVoteCount={bundle.voteCount}
              initialPositiveVoteRate={bundle.voteRate}
            />
          </div>
        </div>

      </div>
    </aside>
  );
}
