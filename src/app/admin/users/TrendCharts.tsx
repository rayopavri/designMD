"use client";

import { useState } from "react";
import type { TrendPoint, Trends } from "@/lib/db/queries/admin-insights";
import { BORDER, BORDER_SOFT, DANGER, INK, MONO, MUTED, SUB, SURFACE, VIOLET } from "@/lib/ui-data/tokens";

type Measure = { key: Exclude<keyof TrendPoint, "day">; label: string; color: string; needsEvents?: boolean };

// One measure per chart: they differ in scale, so they never share an axis.
const MEASURES: Measure[] = [
  { key: "signUps", label: "Sign-ups", color: VIOLET },
  { key: "generations", label: "Generations started", color: VIOLET },
  { key: "failed", label: "Failed runs", color: DANGER },
  { key: "downloads", label: "Downloads + exports", color: VIOLET, needsEvents: true },
  { key: "copies", label: "Copies", color: VIOLET, needsEvents: true },
];

const W = 280;
const H = 72;

const fmtDay = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

function MiniBars({ trends, measure }: { trends: Trends; measure: Measure }) {
  const [hover, setHover] = useState<number | null>(null);
  const values = trends.points.map((p) => p[measure.key]);
  const total = values.reduce((a, b) => a + b, 0);
  const max = Math.max(1, ...values);
  const slot = values.length ? W / values.length : W;
  // 2-unit gap between bars, shrinking when there are many so bars stay visible.
  const gap = Math.min(2, slot * 0.3);
  const barW = Math.max(0.5, slot - gap);
  const hovered = hover === null ? null : trends.points[hover];
  const unit = trends.bucket === "week" ? "week of " : "";
  const off = measure.needsEvents && !trends.eventsTracked;

  return (
    <div className="rounded-lg border p-3" style={{ borderColor: BORDER, background: SURFACE }}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[12px]" style={{ color: SUB }}>
          {measure.label}
        </span>
        <span className="text-[16px] tabular-nums" style={{ color: INK }}>
          {off ? "—" : total.toLocaleString()}
        </span>
      </div>
      <div className="mt-2">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="w-full h-[72px] block"
          preserveAspectRatio="none"
          role="img"
          aria-label={`${measure.label} per ${trends.bucket}: ${total} in total, peak ${max}`}
          onMouseLeave={() => setHover(null)}
        >
          <line x1={0} x2={W} y1={H - 0.5} y2={H - 0.5} stroke={BORDER_SOFT} strokeWidth={1} />
          {values.map((v, i) => {
            const h = v === 0 ? 0 : Math.max(2, (v / max) * (H - 4));
            return (
              <g key={trends.points[i].day} onMouseEnter={() => setHover(i)}>
                {/* Hit target: the whole column, wider than the bar. */}
                <rect x={i * slot} y={0} width={slot} height={H} fill="transparent" />
                {h > 0 ? (
                  <rect
                    x={i * slot + gap / 2}
                    y={H - h}
                    width={barW}
                    height={h}
                    rx={Math.min(2, barW / 2)}
                    fill={measure.color}
                    opacity={hover === null || hover === i ? 1 : 0.45}
                  />
                ) : null}
              </g>
            );
          })}
        </svg>
      </div>
      <div className="mt-1 flex justify-between text-[10.5px]" style={{ color: MUTED, fontFamily: MONO }}>
        <span>{trends.points.length ? fmtDay(trends.points[0].day) : ""}</span>
        {hovered ? (
          <span style={{ color: INK }} aria-live="polite">
            {unit}
            {fmtDay(hovered.day)}: <span className="tabular-nums">{hovered[measure.key].toLocaleString()}</span>
          </span>
        ) : (
          <span>{off ? "starts once the database update runs" : `peak ${max.toLocaleString()}`}</span>
        )}
        <span>{trends.points.length ? fmtDay(trends.points[trends.points.length - 1].day) : ""}</span>
      </div>
    </div>
  );
}

export function TrendCharts({ trends }: { trends: Trends }) {
  const [table, setTable] = useState(false);
  if (trends.points.length === 0) return null;
  return (
    <section className="mt-5">
      <div className="flex items-center justify-between">
        <h2 className="text-[10.5px] uppercase tracking-[0.18em]" style={{ fontFamily: MONO, color: MUTED }}>
          Trends, per {trends.bucket} (UTC)
        </h2>
        <button
          type="button"
          onClick={() => setTable((v) => !v)}
          className="text-[11.5px] underline-offset-2 hover:underline"
          style={{ color: SUB }}
        >
          {table ? "Show charts" : "Show as table"}
        </button>
      </div>
      {table ? (
        <div className="mt-2 max-h-80 overflow-auto rounded-lg border" style={{ borderColor: BORDER }}>
          <table className="w-full text-[12px]">
            <thead style={{ background: SURFACE, color: MUTED }}>
              <tr className="text-left">
                <th className="px-3 py-2 font-normal">{trends.bucket === "week" ? "Week of" : "Day"}</th>
                {MEASURES.map((m) => (
                  <th key={m.key} className="px-3 py-2 font-normal text-right">
                    {m.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...trends.points].reverse().map((p) => (
                <tr key={p.day} className="border-t" style={{ borderColor: BORDER_SOFT }}>
                  <td className="px-3 py-1.5 whitespace-nowrap" style={{ color: SUB }}>
                    {p.day}
                  </td>
                  {MEASURES.map((m) => (
                    <td key={m.key} className="px-3 py-1.5 text-right tabular-nums">
                      {m.needsEvents && !trends.eventsTracked ? "—" : p[m.key].toLocaleString()}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {MEASURES.map((m) => (
            <MiniBars key={m.key} trends={trends} measure={m} />
          ))}
        </div>
      )}
    </section>
  );
}
