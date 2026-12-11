import { test } from "node:test";
import assert from "node:assert/strict";
import { csvCell, dashboardCsv } from "./dashboard-csv";
import type { AdminUserRow } from "@/lib/db/queries/admin-dashboard";

test("csvCell quotes commas, quotes and newlines", () => {
  assert.equal(csvCell("plain"), "plain");
  assert.equal(csvCell("a,b"), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell("two\nlines"), '"two\nlines"');
  assert.equal(csvCell(null), "");
  assert.equal(csvCell(12), "12");
});

test("csvCell neutralises spreadsheet formulas in text", () => {
  assert.equal(csvCell("=HYPERLINK(1)"), "'=HYPERLINK(1)");
  assert.equal(csvCell("@cmd"), "'@cmd");
  assert.equal(csvCell("-1+2"), "'-1+2");
  assert.equal(csvCell(-3), "-3");
});

const totals = { bundles: 0, downloads: 0, copies: 0, likes: 0, votes: 0, workedVotes: 0 };

test("dashboardCsv writes one line per DESIGN.md and one per empty account", () => {
  const rows: AdminUserRow[] = [
    {
      id: "u1",
      displayName: "Ada",
      email: "ada@example.com",
      isEditor: true,
      createdAt: "2026-01-02T10:00:00.000Z",
      lastSeenAt: "2026-02-03T10:00:00.000Z",
      totals,
      bundles: [
        {
          id: "b1",
          slug: "stripe",
          title: "Stripe, Inc.",
          status: "published",
          sourceDomain: "stripe.com",
          downloadCount: 5,
          copyCount: 2,
          likeCount: 3,
          voteCount: 4,
          workedVoteCount: 3,
          createdAt: "2026-01-05T00:00:00.000Z",
        },
      ],
    },
    { id: "u2", displayName: "Bo", email: "bo@example.com", isEditor: false, createdAt: null, lastSeenAt: null, totals, bundles: [] },
  ];
  const lines = dashboardCsv(rows, "https://uiuxskills.com").replace(/^﻿/, "").trimEnd().split("\r\n");
  assert.equal(lines.length, 3);
  assert.equal(
    lines[1],
    'Ada,ada@example.com,yes,2026-01-02,2026-02-03,"Stripe, Inc.",stripe.com,published,2026-01-05,https://uiuxskills.com/library/stripe,5,2,3,3,4',
  );
  assert.equal(lines[2], "Bo,bo@example.com,no,,,,,,,,0,0,0,0,0");
});
