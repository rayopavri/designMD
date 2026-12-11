"use client";

import { useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { lastDays } from "@/lib/admin/date-range";
import { BORDER, INK, MONO, MUTED, SUB, SURFACE, VIOLET } from "@/lib/ui-data/tokens";

const PRESETS = [
  { label: "7 days", days: 7 },
  { label: "30 days", days: 30 },
  { label: "90 days", days: 90 },
] as const;

/** Preset and custom date range, kept in the URL so the server re-queries. */
export function DateRangeBar({ from, to }: { from: string | null; to: string | null }) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  const [draftFrom, setDraftFrom] = useState(from ?? "");
  const [draftTo, setDraftTo] = useState(to ?? "");

  const go = (nextFrom: string, nextTo: string) => {
    setDraftFrom(nextFrom);
    setDraftTo(nextTo);
    const params = new URLSearchParams();
    if (nextFrom) params.set("from", nextFrom);
    if (nextTo) params.set("to", nextTo);
    const qs = params.toString();
    startTransition(() => router.push(qs ? `${pathname}?${qs}` : pathname));
  };

  const today = new Date();
  const activePreset = PRESETS.find((p) => {
    const r = lastDays(p.days, today);
    return r.from === from && r.to === to;
  });
  const isAllTime = !from && !to;

  const chip = (active: boolean) => ({
    borderColor: active ? VIOLET : BORDER,
    background: SURFACE,
    color: active ? INK : SUB,
  });

  return (
    <div className="mt-6 flex flex-wrap items-center gap-2 text-[12.5px]">
      <span className="mr-1 text-[10.5px] uppercase tracking-[0.18em]" style={{ fontFamily: MONO, color: MUTED }}>
        Period
      </span>
      <button type="button" onClick={() => go("", "")} className="h-8 rounded-md border px-3" style={chip(isAllTime)}>
        All time
      </button>
      {PRESETS.map((p) => (
        <button
          key={p.days}
          type="button"
          onClick={() => {
            const r = lastDays(p.days);
            go(r.from, r.to);
          }}
          className="h-8 rounded-md border px-3"
          style={chip(activePreset?.days === p.days)}
        >
          {p.label}
        </button>
      ))}
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          go(draftFrom, draftTo);
        }}
      >
        <input
          type="date"
          value={draftFrom}
          max={draftTo || undefined}
          onChange={(e) => setDraftFrom(e.target.value)}
          className="h-8 rounded-md border px-2 [color-scheme:dark]"
          style={chip(Boolean(from) && !activePreset)}
          aria-label="From date"
        />
        <span style={{ color: MUTED }}>to</span>
        <input
          type="date"
          value={draftTo}
          min={draftFrom || undefined}
          onChange={(e) => setDraftTo(e.target.value)}
          className="h-8 rounded-md border px-2 [color-scheme:dark]"
          style={chip(Boolean(to) && !activePreset)}
          aria-label="To date"
        />
        <button
          type="submit"
          disabled={draftFrom === (from ?? "") && draftTo === (to ?? "")}
          className="h-8 rounded-md border px-3 disabled:opacity-40"
          style={{ borderColor: BORDER, background: SURFACE, color: INK }}
        >
          Apply
        </button>
      </form>
      {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" style={{ color: SUB }} aria-label="Loading" /> : null}
    </div>
  );
}
