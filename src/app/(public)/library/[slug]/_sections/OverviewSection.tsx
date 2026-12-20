"use client";

import { humanizeSlug, type BusinessProfile } from "@/lib/ai/business-profile";
import { SectionCoverage } from "@/components/ui/SectionCoverage";
import {
  BORDER,
  BORDER_SOFT,
  INK,
  LIME,
  MONO,
  MUTED,
  SUB,
  SURFACE,
} from "@/lib/ui-data/tokens";
import { type Bundle } from "@/lib/ui-data/bundles";

/**
 * Overview: the per-surface coverage breakdown, the brand palette, and any
 * accessibility advisory. When the hero is showing a stored screenshot, this
 * section also carries the live token-rendered PreviewPane; when the hero is
 * already the PreviewPane (no screenshot yet) we skip it to avoid duplication.
 */
export function OverviewSection({ bundle }: { bundle: Bundle }) {
  return (
    <section className="border-b" style={{ borderColor: BORDER_SOFT }}>
      <div className="mx-auto max-w-6xl px-6 lg:px-8 py-16">
        <div className="grid grid-cols-12 gap-y-8 lg:gap-x-8">
          <div className="col-span-12 lg:col-span-3">
            <h2 className="text-[28px] leading-[1.08] font-medium tracking-[-0.018em]">
              What the spec covers
            </h2>
            <p className="mt-5 text-[13.5px] leading-[1.6]" style={{ color: SUB }}>
              How much each section of this DESIGN.md defines. A short bar is where your AI has to guess.
            </p>
          </div>
          <div className="col-span-12 lg:col-span-9 space-y-6">
            <div className="rounded-xl border p-6" style={{ borderColor: BORDER, background: SURFACE }}>
              <div className="text-[12px] font-medium mb-4" style={{ color: MUTED }}>
                Coverage by section
              </div>
              {bundle.sectionCoverage ? (
                <SectionCoverage coverage={bundle.sectionCoverage} />
              ) : null}
            </div>

            {bundle.businessProfile ? <BusinessNote profile={bundle.businessProfile} /> : null}

            {bundle.accessibilityNotes ? (
              <AccessibilityNote notes={bundle.accessibilityNotes} />
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}

function BusinessNote({ profile }: { profile: BusinessProfile }) {
  const tags = [profile.type, profile.industry].filter((t) => t !== "other").map(humanizeSlug);
  const rows: Array<[string, string]> = [];
  if (profile.offerings.length) rows.push(["Offers", profile.offerings.join(", ")]);
  if (profile.features.length) rows.push(["Features", profile.features.join(" · ")]);
  if (profile.pricingModel !== "not-shown") rows.push(["Pricing", humanizeSlug(profile.pricingModel)]);
  return (
    <div className="rounded-xl border p-5" style={{ borderColor: BORDER, background: SURFACE }}>
      <div className="text-[12px] mb-2.5 font-medium" style={{ color: MUTED }}>
        The business behind it
      </div>
      {profile.niche ? (
        <p className="text-[13px] leading-[1.6]" style={{ color: SUB }}>
          {profile.niche.charAt(0).toUpperCase() + profile.niche.slice(1)}
          {tags.length ? <span style={{ color: MUTED }}> · {tags.join(", ")}</span> : null}
        </p>
      ) : null}
      {rows.length > 0 ? (
        <dl className="mt-3 space-y-1.5">
          {rows.map(([label, value]) => (
            <div key={label} className="text-[12px] leading-[1.5]" style={{ color: MUTED }}>
              <dt className="inline">{label}: </dt>
              <dd className="inline">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  );
}

function AccessibilityNote({ notes }: { notes: string }) {
  const lines = notes.split("\n").map((l) => l.trim()).filter(Boolean);
  const [stored, ...rest] = lines;
  // Notes written before the grammar fix say "1 color combination don't meet".
  const summary = stored?.replace(/^1 color combination don't meet/, "1 color combination doesn't meet");
  return (
    <div className="rounded-xl border p-5" style={{ borderColor: BORDER, background: SURFACE }}>
      <div
        className="text-[12px] mb-2.5 font-medium"
        style={{ color: MUTED }}
      >
        Accessibility advisory
      </div>
      {summary ? (
        <p className="text-[13px] leading-[1.6]" style={{ color: SUB }}>
          {summary}
        </p>
      ) : null}
      {rest.length > 0 ? (
        <div className="mt-3 space-y-1.5">
          {rest.map((line, i) => (
            <div
              key={i}
              className="text-[12px] leading-[1.5]"
              style={{ color: MUTED }}
            >
              {line}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
