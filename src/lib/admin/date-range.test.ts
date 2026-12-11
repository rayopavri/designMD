import { test } from "node:test";
import assert from "node:assert/strict";
import { isWithin, lastDays, parseDateRange, trendWindow } from "./date-range";

test("parseDateRange makes the end day inclusive", () => {
  const r = parseDateRange("2026-03-01", "2026-03-31");
  assert.equal(r.start?.toISOString(), "2026-03-01T00:00:00.000Z");
  assert.equal(r.end?.toISOString(), "2026-04-01T00:00:00.000Z");
  assert.ok(isWithin(new Date("2026-03-31T23:59:59Z"), r));
  assert.ok(!isWithin(new Date("2026-04-01T00:00:00Z"), r));
  assert.ok(!isWithin(new Date("2026-02-28T23:59:59Z"), r));
});

test("parseDateRange ignores bad input and swaps reversed ends", () => {
  assert.deepEqual(parseDateRange("nope", ["2026-01-01"]), { start: null, end: null, from: null, to: null });
  assert.equal(parseDateRange("2026-02-31", undefined).from, null);
  const r = parseDateRange("2026-05-10", "2026-05-01");
  assert.equal(r.from, "2026-05-01");
  assert.equal(r.to, "2026-05-10");
});

test("an open range matches everything on its open side", () => {
  const r = parseDateRange("2026-01-01", undefined);
  assert.ok(isWithin(new Date("2099-01-01"), r));
  assert.ok(!isWithin(new Date("2025-12-31T23:00:00Z"), r));
});

test("lastDays counts today as one of the days", () => {
  assert.deepEqual(lastDays(7, new Date("2026-12-11T15:00:00Z")), { from: "2026-12-05", to: "2026-12-11" });
});

test("trendWindow: all time charts the last 90 days by day", () => {
  const w = trendWindow({ start: null, end: null }, new Date("2026-12-11T15:00:00Z"));
  assert.equal(w.bucket, "day");
  assert.equal(w.days.length, 90);
  assert.equal(w.days[0], "2026-09-13");
  assert.equal(w.days.at(-1), "2026-12-11");
});

test("trendWindow: a long period goes week by week from a Monday", () => {
  const r = parseDateRange("2026-01-01", "2026-12-31");
  const w = trendWindow(r, new Date("2026-12-11T15:00:00Z"));
  assert.equal(w.bucket, "week");
  assert.equal(w.days[0], "2025-12-29"); // the Monday of the week holding Jan 1
  assert.equal(new Date(`${w.days[0]}T00:00:00Z`).getUTCDay(), 1);
  assert.ok(w.end.toISOString().startsWith("2026-12-12")); // clipped to today
});

test("trendWindow: a period in the future has no points", () => {
  const w = trendWindow(parseDateRange("2027-01-01", "2027-01-31"), new Date("2026-12-11T15:00:00Z"));
  assert.deepEqual(w.days, []);
});
