import { test } from "node:test";
import assert from "node:assert/strict";
import { isWithin, lastDays, parseDateRange } from "./date-range";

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
