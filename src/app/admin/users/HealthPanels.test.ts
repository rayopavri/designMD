import { test } from "node:test";
import assert from "node:assert/strict";
import { fmtDuration } from "./HealthPanels";

test("fmtDuration reads as seconds, then minutes", () => {
  assert.equal(fmtDuration(null), "—");
  assert.equal(fmtDuration(42), "42s");
  assert.equal(fmtDuration(120), "2m");
  assert.equal(fmtDuration(135), "2m 15s");
});
