import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as tokens from "./tokens";

// globals.css mirrors tokens.ts for Tailwind arbitrary values and plain CSS.
// The two drifted before (MUTED vs --faint); this keeps them identical.
const CSS_TO_TOKEN: Record<string, keyof typeof tokens> = {
  "--bg": "BG",
  "--surface": "SURFACE",
  "--surface-2": "SURFACE_2",
  "--hover-card": "HOVER_CARD",
  "--hover-row": "HOVER_ROW",
  "--ink": "INK",
  "--sub": "SUB",
  "--muted": "MUTED",
  "--border": "BORDER",
  "--border-soft": "BORDER_SOFT",
  "--violet": "VIOLET",
  "--lime": "LIME",
  "--peach": "PEACH",
  "--danger": "DANGER",
  "--cyan": "CYAN",
};

const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
const root = css.slice(css.indexOf(":root {"), css.indexOf("}", css.indexOf(":root {")));

test("every colour variable in globals.css matches tokens.ts", () => {
  const declared = [...root.matchAll(/(--[a-z0-9-]+):\s*(#[0-9A-Fa-f]{6})\s*;/g)];
  assert.ok(declared.length > 0, "no colour variables found in :root");
  for (const [, name, value] of declared) {
    const token = CSS_TO_TOKEN[name];
    assert.ok(token, `${name} has no matching token in tokens.ts`);
    assert.equal(value.toUpperCase(), String(tokens[token]).toUpperCase(), `${name} != ${token}`);
  }
});

test("every colour token is mirrored in globals.css", () => {
  for (const name of Object.keys(CSS_TO_TOKEN)) {
    assert.match(root, new RegExp(`${name}:\\s*#`), `${name} missing from globals.css`);
  }
});
