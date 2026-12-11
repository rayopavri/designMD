/**
 * CSV of the admin dashboard: one line per DESIGN.md, with its owner's name
 * and email, and one line for each account that has generated nothing.
 */
import type { AdminUserRow } from "@/lib/db/queries/admin-dashboard";

const HEADER = [
  "Name",
  "Email",
  "Admin",
  "Joined",
  "Last seen",
  "DESIGN.md",
  "Website",
  "Status",
  "Created",
  "Link",
  "Downloads",
  "Copies",
  "Likes",
  "Worked votes",
  "All votes",
];

/**
 * Quote one cell. Names, titles and domains come from users and scraped
 * sites, so a leading = + - @ (or tab / CR) is prefixed with ' to stop a
 * spreadsheet running it as a formula.
 */
export function csvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return "";
  let s = String(value);
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "");

export function dashboardCsv(rows: AdminUserRow[], origin: string): string {
  const lines = [HEADER.map(csvCell).join(",")];
  for (const u of rows) {
    const person = [u.displayName, u.email, u.isEditor ? "yes" : "no", day(u.createdAt), day(u.lastSeenAt)];
    if (u.bundles.length === 0) {
      lines.push([...person, "", "", "", "", "", 0, 0, 0, 0, 0].map(csvCell).join(","));
      continue;
    }
    for (const b of u.bundles) {
      lines.push(
        [
          ...person,
          b.title,
          b.sourceDomain,
          b.status,
          day(b.createdAt),
          `${origin}/library/${encodeURIComponent(b.slug)}`,
          b.downloadCount,
          b.copyCount,
          b.likeCount,
          b.workedVoteCount,
          b.voteCount,
        ]
          .map(csvCell)
          .join(","),
      );
    }
  }
  // CRLF line ends and a BOM so Excel reads it as UTF-8.
  return "﻿" + lines.join("\r\n") + "\r\n";
}
