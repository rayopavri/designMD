"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ExternalLink, Play, Sparkles, X } from "lucide-react";
import {
  BORDER,
  DANGER,
  INK,
  LIME,
  MONO,
  MUTED,
  PEACH,
  SUB,
  SURFACE,
  VIOLET,
} from "@/lib/ui-data/tokens";

export type DiscoveryStatus =
  | "unclassified"
  | "classified"
  | "auto_drafted"
  | "queued_for_review"
  | "approved"
  | "rejected"
  | "duplicate";

export interface DiscoveryRow {
  id: string;
  source: string;
  url: string;
  title: string | null;
  description: string | null;
  signal: string | null;
  authorHandle: string | null;
  authorUrl: string | null;
  license: string | null;
  discoveredAt: string;
  compositeScore: number | null;
  contentQuality: number | null;
  specificityScore: number | null;
  isAiGenerated: boolean | null;
  suggestedCategory: string | null;
  suggestedStyle: string[];
  notes: string | null;
  status: DiscoveryStatus;
  rejectedReason: string | null;
  bundle: { slug: string; status: string } | null;
}

export interface SourceRow {
  source: string;
  lastRunAt: string;
  lastRunStatus: string;
  itemsFound: number;
}

const TABS: Array<{ status: DiscoveryStatus; label: string }> = [
  { status: "classified", label: "To review" },
  { status: "unclassified", label: "Waiting for classifier" },
  { status: "approved", label: "Generated" },
  { status: "rejected", label: "Rejected" },
  { status: "duplicate", label: "Already in library" },
];

const SOURCE_LABEL: Record<string, string> = {
  hackernews: "Hacker News",
  github: "GitHub",
  awwwards: "Awwwards",
};

const REASON_LABEL: Record<string, string> = {
  classifier_unsafe: "Classifier: not safe to feature",
  classifier_irrelevant: "Classifier: not a product site",
  editor_rejected: "Rejected by an editor",
  awwwards_score_below_min: "Awwwards score below 7.40",
  awwwards_page_missing: "Awwwards page no longer exists",
};

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function scoreColour(score: number): string {
  if (score >= 70) return LIME;
  if (score >= 45) return PEACH;
  return MUTED;
}

function Score({ row }: { row: DiscoveryRow }) {
  if (row.compositeScore == null) return <span style={{ color: MUTED }}>—</span>;
  return (
    <span
      className="tabular-nums text-[15px]"
      style={{ color: scoreColour(row.compositeScore), fontFamily: MONO }}
      title={`Quality ${row.contentQuality ?? "?"}, specificity ${row.specificityScore ?? "?"}${row.isAiGenerated ? ", reads as a template (−20)" : ""}`}
    >
      {row.compositeScore}
    </span>
  );
}

export function DiscoveryClient({
  status,
  counts,
  rows,
  sources,
}: {
  status: DiscoveryStatus;
  counts: Partial<Record<DiscoveryStatus, number>>;
  rows: DiscoveryRow[];
  sources: SourceRow[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [, startTransition] = useTransition();

  async function post(url: string, body: unknown, key: string, success: string) {
    setBusy(key);
    setMessage(null);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setMessage({ tone: "error", text: data.error ?? "Something went wrong. Try again." });
      } else {
        setMessage({ tone: "ok", text: success });
      }
      startTransition(() => router.refresh());
    } catch {
      setMessage({ tone: "error", text: "Could not reach the server. Check your connection and try again." });
    } finally {
      setBusy(null);
    }
  }

  const generate = (row: DiscoveryRow) =>
    post(
      `/api/admin/discovery/${row.id}`,
      { action: "generate" },
      row.id,
      `Generating ${hostOf(row.url)}. It will appear as your private draft in Bundles; publish it from there once you've checked it.`,
    );

  const reject = (row: DiscoveryRow) =>
    post(`/api/admin/discovery/${row.id}`, { action: "reject" }, row.id, `Rejected ${hostOf(row.url)}.`);

  const runNow = () =>
    post(
      "/api/admin/discovery/run",
      {},
      "run",
      "Discovery started. New sites show up under Waiting for classifier, then move to To review within a few minutes.",
    );

  const actionable = status === "classified" || status === "unclassified";

  return (
    <div className="mx-auto max-w-6xl px-6 lg:px-8 py-10" style={{ color: INK }}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-[24px] tracking-tight">Discovery</h1>
          <p className="mt-1 text-[13px] max-w-2xl" style={{ color: SUB }}>
            New product sites from Hacker News (Show HN) and rising GitHub projects, screened and scored by
            Claude Haiku. It runs every Monday. Generate starts the normal pipeline as your private draft.
          </p>
        </div>
        <button
          type="button"
          onClick={runNow}
          disabled={busy !== null}
          className="inline-flex items-center gap-1.5 h-9 rounded-md border px-3 text-[12.5px] disabled:opacity-40"
          style={{ borderColor: BORDER, background: SURFACE, color: INK }}
        >
          <Play className="h-3.5 w-3.5" style={{ color: SUB }} />
          {busy === "run" ? "Starting…" : "Run discovery now"}
        </button>
      </div>

      {sources.length > 0 ? (
        <p className="mt-3 text-[12px]" style={{ color: MUTED }}>
          {sources
            .map(
              (s) =>
                `${SOURCE_LABEL[s.source] ?? s.source}: last run ${fmtDate(s.lastRunAt)}, ${s.itemsFound} found${s.lastRunStatus === "error" ? " (failed)" : s.lastRunStatus === "blocked" ? " (blocked)" : ""}`,
            )
            .join(" · ")}
        </p>
      ) : (
        <p className="mt-3 text-[12px]" style={{ color: MUTED }}>
          Discovery hasn&apos;t run yet.
        </p>
      )}

      <nav className="mt-6 flex flex-wrap gap-2" aria-label="Candidate status">
        {TABS.map((tab) => {
          const active = tab.status === status;
          return (
            <Link
              key={tab.status}
              href={`/admin/discovery?status=${tab.status}`}
              className="inline-flex items-center gap-1.5 h-8 rounded-full border px-3 text-[12.5px]"
              style={{
                borderColor: active ? VIOLET : BORDER,
                background: active ? SURFACE : "transparent",
                color: active ? INK : SUB,
              }}
              aria-current={active ? "page" : undefined}
            >
              {tab.label}
              <span className="tabular-nums" style={{ color: MUTED }}>
                {counts[tab.status] ?? 0}
              </span>
            </Link>
          );
        })}
      </nav>

      {message ? (
        <p
          role="status"
          className="mt-4 text-[13px]"
          style={{ color: message.tone === "error" ? DANGER : LIME }}
        >
          {message.text}
        </p>
      ) : null}

      {rows.length === 0 ? (
        <div className="mt-6 rounded-lg border px-5 py-10 text-center text-[13px]" style={{ borderColor: BORDER, color: SUB }}>
          {status === "classified"
            ? "Nothing to review. Run discovery, or wait for Monday's run."
            : "No candidates here."}
        </div>
      ) : (
        <ul className="mt-6 divide-y rounded-lg border" style={{ borderColor: BORDER }}>
          {rows.map((row) => (
            <li
              key={row.id}
              className="grid grid-cols-[48px_1fr] sm:grid-cols-[56px_1fr_auto] gap-x-4 gap-y-3 px-4 py-4"
              style={{ borderColor: BORDER }}
            >
              <div className="pt-0.5">
                <Score row={row} />
              </div>

              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <a
                    href={row.url}
                    target="_blank"
                    rel="noopener noreferrer nofollow"
                    className="inline-flex items-center gap-1 text-[14px] font-medium hover:underline break-all"
                    style={{ color: INK }}
                  >
                    {hostOf(row.url)}
                    <ExternalLink className="h-3 w-3 shrink-0" style={{ color: MUTED }} />
                  </a>
                  {row.suggestedCategory ? (
                    <span className="text-[12px]" style={{ color: SUB }}>
                      {row.suggestedCategory}
                    </span>
                  ) : null}
                  {row.suggestedStyle.map((s) => (
                    <span
                      key={s}
                      className="rounded-full border px-2 text-[12px]"
                      style={{ borderColor: BORDER, color: SUB }}
                    >
                      {s}
                    </span>
                  ))}
                  {row.isAiGenerated ? (
                    <span className="text-[12px]" style={{ color: PEACH }}>
                      reads as a template
                    </span>
                  ) : null}
                </div>

                {row.title ? (
                  <p className="mt-1 text-[13px] break-words" style={{ color: INK }}>
                    {row.title}
                  </p>
                ) : null}
                {row.description ? (
                  <p className="mt-0.5 text-[12.5px] break-words" style={{ color: SUB }}>
                    {row.description}
                  </p>
                ) : null}
                {row.notes ? (
                  <p className="mt-1.5 text-[12.5px] break-words" style={{ color: SUB }}>
                    <Sparkles className="inline h-3 w-3 mr-1 -mt-0.5" style={{ color: VIOLET }} aria-hidden />
                    {row.notes}
                  </p>
                ) : null}

                <p className="mt-1.5 text-[12px]" style={{ color: MUTED }}>
                  {SOURCE_LABEL[row.source] ?? row.source}
                  {row.signal ? ` · ${row.signal}` : ""}
                  {row.authorHandle ? (
                    <>
                      {" · by "}
                      {row.authorUrl ? (
                        <a href={row.authorUrl} target="_blank" rel="noopener noreferrer nofollow" className="hover:underline">
                          {row.authorHandle}
                        </a>
                      ) : (
                        row.authorHandle
                      )}
                    </>
                  ) : null}
                  {row.license ? ` · ${row.license}` : ""}
                  {` · found ${fmtDate(row.discoveredAt)}`}
                </p>

                {row.status === "rejected" && row.rejectedReason ? (
                  <p className="mt-1 text-[12px]" style={{ color: MUTED }}>
                    {REASON_LABEL[row.rejectedReason] ?? row.rejectedReason}
                  </p>
                ) : null}
                {row.bundle ? (
                  <p className="mt-1 text-[12px]">
                    <Link href={`/library/${row.bundle.slug}`} className="hover:underline" style={{ color: VIOLET }}>
                      Open the design skill ({row.bundle.status === "personal" ? "draft" : row.bundle.status})
                    </Link>
                  </p>
                ) : row.status === "approved" ? (
                  <p className="mt-1 text-[12px]" style={{ color: MUTED }}>
                    Generating. The link appears here when the draft is ready.
                  </p>
                ) : null}
              </div>

              {actionable ? (
                <div className="col-span-2 sm:col-span-1 flex items-start gap-2 sm:justify-end">
                  <button
                    type="button"
                    onClick={() => generate(row)}
                    disabled={busy !== null}
                    className="inline-flex items-center h-8 rounded-full px-3.5 text-[12.5px] font-medium disabled:opacity-40"
                    style={{ background: INK, color: "#0A0A0B" }}
                  >
                    {busy === row.id ? "Working…" : "Generate"}
                  </button>
                  <button
                    type="button"
                    onClick={() => reject(row)}
                    disabled={busy !== null}
                    className="inline-flex items-center gap-1 h-8 rounded-full border px-3 text-[12.5px] disabled:opacity-40"
                    style={{ borderColor: BORDER, color: SUB }}
                    aria-label={`Reject ${hostOf(row.url)}`}
                  >
                    <X className="h-3.5 w-3.5" />
                    Reject
                  </button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
