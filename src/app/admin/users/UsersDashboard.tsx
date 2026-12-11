"use client";

import { Fragment, useMemo, useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight, Download, Search } from "lucide-react";
import { dashboardCsv } from "./dashboard-csv";
import { DateRangeBar } from "./DateRangeBar";
import { HealthPanels } from "./HealthPanels";
import { InsightPanels } from "./InsightPanels";
import { TrendCharts } from "./TrendCharts";
import type { Conversion, QualityReview, Refusals, Trends } from "@/lib/db/queries/admin-insights";
import type { ActiveUsers, GenerationHealth } from "@/lib/db/queries/admin-health";
import type { AdminDashboardData, AdminUserRow } from "@/lib/db/queries/admin-dashboard";
import {
  BG,
  BORDER,
  BORDER_SOFT,
  INK,
  LIME,
  MONO,
  MUTED,
  SUB,
  SURFACE,
  VIOLET,
} from "@/lib/ui-data/tokens";

type SortKey = "joined" | "bundles" | "downloads" | "likes" | "workedVotes";

const SORTS: Array<{ key: SortKey; label: string }> = [
  { key: "bundles", label: "Most skills" },
  { key: "downloads", label: "Most downloads" },
  { key: "likes", label: "Most likes" },
  { key: "workedVotes", label: "Most worked votes" },
  { key: "joined", label: "Newest" },
];

const fmtDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "—";

const fmtNum = (n: number) => n.toLocaleString();

function sortUsers(rows: AdminUserRow[], key: SortKey): AdminUserRow[] {
  const copy = [...rows];
  copy.sort((a, b) => {
    if (key === "joined") return (b.createdAt ?? "").localeCompare(a.createdAt ?? "");
    return b.totals[key] - a.totals[key];
  });
  return copy;
}

/** "8 / 10" worked votes, with the share that worked; "—" when nobody voted. */
function WorkedVotes({ worked, total }: { worked: number; total: number }) {
  if (total === 0) return <span style={{ color: MUTED }}>—</span>;
  return (
    <span title={`${worked} of ${total} voters said it worked`}>
      {fmtNum(worked)}
      <span style={{ color: MUTED }}> / {fmtNum(total)}</span>
    </span>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg border px-4 py-3" style={{ borderColor: BORDER, background: SURFACE }}>
      <div className="text-[10.5px] uppercase tracking-[0.18em]" style={{ fontFamily: MONO, color: MUTED }}>
        {label}
      </div>
      <div className="mt-1 text-[22px] tabular-nums" style={{ color: INK }}>
        {fmtNum(value)}
      </div>
    </div>
  );
}

export function UsersDashboard({
  data,
  health,
  active,
  insights,
  from,
  to,
}: {
  data: AdminDashboardData;
  health: GenerationHealth;
  active: ActiveUsers;
  insights: { conversion: Conversion; quality: QualityReview; refusals: Refusals; trends: Trends };
  from: string | null;
  to: string | null;
}) {
  const ranged = Boolean(from || to);
  const periodLabel = ranged ? `${from ?? "the start"} to ${to ?? "today"}` : null;
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("bundles");
  const [open, setOpen] = useState<Set<string>>(new Set());

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? data.users.filter(
          (u) =>
            u.displayName.toLowerCase().includes(q) ||
            (u.email ?? "").toLowerCase().includes(q) ||
            u.bundles.some((b) => b.title.toLowerCase().includes(q) || (b.sourceDomain ?? "").includes(q)),
        )
      : data.users;
    return sortUsers(filtered, sort);
  }, [data.users, query, sort]);

  const exportCsv = () => {
    const blob = new Blob([dashboardCsv(rows, window.location.origin)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = ranged
      ? `uiuxskills-users-${from ?? "start"}-to-${to ?? "today"}.csv`
      : `uiuxskills-users-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const rowKey = (u: AdminUserRow) => u.id ?? "anonymous";
  const toggle = (key: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <div className="mx-auto max-w-6xl px-6 lg:px-8 py-10" style={{ color: INK }}>
      <h1 className="text-[24px] tracking-tight">Admin dashboard</h1>
      <p className="mt-1 text-[13px]" style={{ color: SUB }}>
        Every account, the DESIGN.md skills it generated, and how they are used.
      </p>

      <DateRangeBar key={`${from}|${to}`} from={from} to={to} />
      {periodLabel ? (
        <p className="mt-2 text-[12px]" style={{ color: MUTED }}>
          {periodLabel} (UTC): sign-ups and designs generated in this period, and the likes, votes,
          downloads and copies those designs got in it.
          {data.usageDated
            ? " Downloads and copies are dated from the release that started recording them."
            : " Downloads and copies are all-time totals (*) until the database update that dates them is run."}
        </p>
      ) : null}

      <div className="mt-5 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
        <Stat label={ranged ? "Sign-ups" : "Users"} value={data.totals.signUps} />
        <Stat label="DESIGN.md" value={data.totals.bundles} />
        <Stat label={ranged && !data.usageDated ? "Downloads*" : "Downloads"} value={data.totals.downloads} />
        <Stat label={ranged && !data.usageDated ? "Copies*" : "Copies"} value={data.totals.copies} />
        <Stat label="Likes" value={data.totals.likes} />
        <Stat label="Worked votes" value={data.totals.workedVotes} />
        <Stat label="All votes" value={data.totals.votes} />
      </div>

      <HealthPanels health={health} active={active} ranged={ranged} />
      <InsightPanels
        conversion={insights.conversion}
        quality={insights.quality}
        refusals={insights.refusals}
        ranged={ranged}
      />
      <TrendCharts trends={insights.trends} />

      <div className="mt-8 flex flex-wrap items-center gap-3">
        <label
          className="flex items-center gap-2 h-9 flex-1 min-w-[220px] rounded-md border px-3"
          style={{ borderColor: BORDER, background: SURFACE }}
        >
          <Search className="h-3.5 w-3.5" style={{ color: MUTED }} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name, email, skill or domain"
            className="flex-1 bg-transparent outline-none text-[13px]"
            style={{ color: INK }}
            aria-label="Search users"
          />
        </label>
        <select
          value={sort}
          onChange={(e) => setSort(e.target.value as SortKey)}
          className="h-9 rounded-md border px-2 text-[12.5px]"
          style={{ borderColor: BORDER, background: SURFACE, color: INK }}
          aria-label="Sort users"
        >
          {SORTS.map((s) => (
            <option key={s.key} value={s.key}>
              {s.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={exportCsv}
          disabled={rows.length === 0}
          className="inline-flex items-center gap-1.5 h-9 rounded-md border px-3 text-[12.5px] disabled:opacity-40"
          style={{ borderColor: BORDER, background: SURFACE, color: INK }}
          title={query.trim() ? "Download the users matching your search as CSV" : "Download every user as CSV"}
        >
          <Download className="h-3.5 w-3.5" style={{ color: SUB }} />
          {query.trim() ? `Export ${rows.length} as CSV` : "Export CSV"}
        </button>
      </div>

      <div className="mt-4 overflow-x-auto rounded-lg border" style={{ borderColor: BORDER }}>
        <table className="w-full text-[12.5px]">
          <thead style={{ background: SURFACE, color: MUTED, fontFamily: MONO }}>
            <tr className="text-left text-[10.5px] uppercase tracking-[0.14em]">
              <th className="px-3 py-2.5 font-normal">Name</th>
              <th className="px-3 py-2.5 font-normal">Email</th>
              <th className="px-3 py-2.5 font-normal">Joined</th>
              <th className="px-3 py-2.5 font-normal text-right">DESIGN.md</th>
              <th className="px-3 py-2.5 font-normal text-right">Downloads</th>
              <th className="px-3 py-2.5 font-normal text-right">Copies</th>
              <th className="px-3 py-2.5 font-normal text-right">Likes</th>
              <th className="px-3 py-2.5 font-normal text-right" title="Votes that said it worked / all votes">
                Worked
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-3 py-8 text-center" style={{ color: SUB }}>
                  {ranged && !query.trim() ? "No sign-ups or designs in this period." : "No users match."}
                </td>
              </tr>
            ) : null}
            {rows.map((u) => {
              const key = rowKey(u);
              const isOpen = open.has(key);
              const canOpen = u.bundles.length > 0;
              return (
                <Fragment key={key}>
                  <tr
                    className="border-t hover:bg-[var(--hover-row)]"
                    style={{ borderColor: BORDER_SOFT, cursor: canOpen ? "pointer" : "default" }}
                    onClick={() => canOpen && toggle(key)}
                  >
                    <td className="px-3 py-2.5">
                      <span className="inline-flex items-center gap-1.5">
                        {canOpen ? (
                          isOpen ? (
                            <ChevronDown className="h-3.5 w-3.5" style={{ color: SUB }} />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" style={{ color: SUB }} />
                          )
                        ) : (
                          <span className="inline-block w-3.5" />
                        )}
                        <span style={{ color: u.id ? INK : SUB }}>{u.displayName}</span>
                        {u.isEditor ? (
                          <span
                            className="ml-1 rounded px-1.5 py-0.5 text-[9.5px] uppercase tracking-[0.12em]"
                            style={{ fontFamily: MONO, color: BG, background: VIOLET }}
                          >
                            admin
                          </span>
                        ) : null}
                      </span>
                    </td>
                    <td className="px-3 py-2.5" style={{ fontFamily: MONO, color: SUB }}>
                      {u.email ?? "—"}
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap" style={{ color: SUB }}>
                      {fmtDate(u.createdAt)}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{fmtNum(u.totals.bundles)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{fmtNum(u.totals.downloads)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{fmtNum(u.totals.copies)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{fmtNum(u.totals.likes)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap">
                      <WorkedVotes worked={u.totals.workedVotes} total={u.totals.votes} />
                    </td>
                  </tr>
                  {isOpen
                    ? u.bundles.map((b) => (
                        <tr key={b.id} className="border-t" style={{ borderColor: BORDER_SOFT, background: SURFACE }}>
                          <td className="pl-9 pr-3 py-2" colSpan={2}>
                            <Link
                              href={`/library/${encodeURIComponent(b.slug)}`}
                              className="hover:underline"
                              style={{ color: INK }}
                            >
                              {b.title}
                            </Link>
                            {b.sourceDomain ? (
                              <span className="ml-2" style={{ color: MUTED, fontFamily: MONO }}>
                                {b.sourceDomain}
                              </span>
                            ) : null}
                            <span
                              className="ml-2 text-[10.5px] uppercase tracking-[0.12em]"
                              style={{ fontFamily: MONO, color: b.status === "published" ? LIME : SUB }}
                            >
                              {b.status.replace(/_/g, " ")}
                            </span>
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap" style={{ color: SUB }}>
                            {fmtDate(b.createdAt)}
                          </td>
                          <td className="px-3 py-2" />
                          <td className="px-3 py-2 text-right tabular-nums">{fmtNum(b.downloadCount)}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{fmtNum(b.copyCount)}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{fmtNum(b.likeCount)}</td>
                          <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">
                            <WorkedVotes worked={b.workedVoteCount} total={b.voteCount} />
                          </td>
                        </tr>
                      ))
                    : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
