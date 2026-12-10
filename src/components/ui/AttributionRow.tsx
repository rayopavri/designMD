import { ArrowUpRight } from "lucide-react";
import type { Attribution } from "@/lib/ui-data/items";
import { NO_LICENSE_LABEL } from "@/lib/ui-data/license";
import {
  BORDER,
  INK,
  MONO,
  MUTED,
  SUB,
  SURFACE,
  SURFACE_2,
} from "@/lib/ui-data/tokens";

export function AttributionRow({ attr }: { attr: Attribution }) {
  let host = attr.sourceUrl;
  try {
    host = new URL(attr.sourceUrl).host.replace(/^www\./, "");
  } catch {
    // keep raw
  }

  return (
    <div
      className="flex flex-wrap items-center gap-2 text-[11px]"
      style={{ fontFamily: MONO, color: MUTED }}
    >
      {/* A generated bundle is an AI reconstruction *based on* a brand's site,
          not authored by the brand, so never say "by {brand}". */}
      {attr.sourceUrl ? (
        <>
          <span style={{ color: SUB }}>based on</span>
          <a
            href={attr.sourceUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 h-6 rounded-full border px-2.5"
            style={{ borderColor: BORDER, background: SURFACE, color: INK }}
          >
            <span>{host}</span>
            <ArrowUpRight className="h-3 w-3" style={{ color: SUB }} aria-hidden="true" />
          </a>
        </>
      ) : (
        <span style={{ color: SUB }}>based on an uploaded screenshot</span>
      )}
      <span style={{ color: BORDER }} aria-hidden="true">·</span>
      <span
        className="inline-flex items-center h-5 rounded px-1.5 text-[10px] uppercase tracking-[0.18em]"
        style={{ background: SURFACE_2, border: `1px solid ${BORDER}`, color: SUB }}
        title={attr.license === NO_LICENSE_LABEL ? "No license is granted. Use it as a reference; the brand's own terms still apply." : undefined}
      >
        {attr.license}
      </span>
    </div>
  );
}
