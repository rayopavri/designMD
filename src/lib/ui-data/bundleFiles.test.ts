import { test } from "node:test";
import assert from "node:assert/strict";
import yaml from "js-yaml";
import { buildBundleFiles, skillNameFromSlug, yamlString, CURSOR_RULE_PATH } from "./bundleFiles";
import type { ToolId } from "./toolPref";

const DESIGN = "---\nname: Acme\n---\n# Acme\n\n## Colors\n- primary: #FF5500\n";
const COMPANION = "You are a UI engineer. Use the Acme primary for the main action only.";

function build(companionMd: string | null, extra: Partial<Parameters<typeof buildBundleFiles>[0]> = {}) {
  return buildBundleFiles({
    slug: "acme",
    name: "Acme",
    version: "1.0.0",
    designMd: DESIGN,
    companionMd,
    tool: "claude",
    ...extra,
  });
}

/** Parse a leading `---` frontmatter block with a real YAML parser. */
function frontmatter(text: string): Record<string, unknown> {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(m, "file starts with a frontmatter block");
  const parsed = yaml.load(m[1]);
  assert.ok(parsed && typeof parsed === "object", "frontmatter is a YAML mapping");
  return parsed as Record<string, unknown>;
}

const SKILL = "skills/acme-design-system/SKILL.md";

test("bundle with a companion carries every file", () => {
  const files = build(COMPANION);
  assert.deepEqual(Object.keys(files).sort(), [
    CURSOR_RULE_PATH,
    "AGENTS.md",
    "CLAUDE.md",
    "README.md",
    "companion.md",
    "design.md",
    "skills/acme-design-system/design.md",
    SKILL,
  ].sort());
  assert.equal(files["design.md"], DESIGN);
  assert.equal(files["skills/acme-design-system/design.md"], DESIGN);
  assert.equal(files["companion.md"], COMPANION);
  for (const path of [CURSOR_RULE_PATH, "AGENTS.md", SKILL]) {
    assert.ok(files[path].includes(COMPANION), `${path} inlines the companion`);
  }
  assert.match(files["README.md"], /`companion\.md`/);
  assert.match(files["CLAUDE.md"], /^@AGENTS\.md$/m);
});

test("bundle without a companion still has every other file and never mentions it", () => {
  for (const companion of [null, "   "]) {
    const files = build(companion);
    assert.equal(files["companion.md"], undefined);
    for (const path of ["design.md", "README.md", CURSOR_RULE_PATH, "AGENTS.md", "CLAUDE.md", SKILL]) {
      assert.ok(files[path], `${path} present`);
      assert.doesNotMatch(files[path], /companion\.md/i, `${path} does not mention companion.md`);
    }
    for (const path of [CURSOR_RULE_PATH, "AGENTS.md", SKILL]) {
      assert.doesNotMatch(files[path], /companion/i, `${path} does not claim a companion`);
      assert.match(files[path], /design\.md/);
    }
  }
});

test("README drops companion-prompt steps without a companion, for every tool", () => {
  for (const tool of ["claude", "cursor", "lovable", "figma"] as ToolId[]) {
    const readme = build(null, { tool })["README.md"];
    assert.doesNotMatch(readme, /companion prompt as|companion prompt into|companion prompt at/i);
    const steps = readme.split("## How to use this in")[1].split("## Starter prompts")[0];
    const numbers = [...steps.matchAll(/^(\d+)\. /gm)].map((m) => m[1]);
    assert.deepEqual(numbers, numbers.map((_, i) => String(i + 1)), "steps renumbered");
  }
  const readme = build(COMPANION)["README.md"];
  assert.match(readme, /## Starter prompts/);
  assert.match(readme, /skills\/acme-design-system\//);
  assert.match(readme, /\.claude\/skills\/acme-design-system\//, "Claude step names the real skill folder");
});

test("Cursor rule always applies and references @design.md", () => {
  for (const companion of [COMPANION, null]) {
    const rule = build(companion)[CURSOR_RULE_PATH];
    const fm = frontmatter(rule);
    assert.equal(fm.alwaysApply, true);
    assert.equal(fm.globs, null);
    assert.ok(typeof fm.description === "string" && fm.description.length > 0);
    assert.match(rule, /@design\.md/);
  }
});

test("skill names are sanitized from the slug", () => {
  assert.equal(skillNameFromSlug("acme"), "acme-design-system");
  assert.equal(skillNameFromSlug("Acme Pro: \"Beta\"!"), "acme-pro-beta-design-system");
  assert.equal(skillNameFromSlug("stripe-design-system"), "stripe-design-system");
  assert.equal(skillNameFromSlug("café--ü"), "cafe-u-design-system");
  assert.equal(skillNameFromSlug("claude-ai"), "ai-design-system");
  assert.equal(skillNameFromSlug("---"), "design-system");
  assert.equal(skillNameFromSlug(""), "design-system");
  const long = skillNameFromSlug("a".repeat(30) + "-" + "b".repeat(60));
  assert.ok(long.length <= 64);
  assert.match(long, /^[a-z0-9]+(-[a-z0-9]+)*$/);
  for (const slug of ["x".repeat(63) + "-y", "Ünïcödé ✨ brand", "a__b..c"]) {
    assert.match(skillNameFromSlug(slug), /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.ok(skillNameFromSlug(slug).length <= 64);
  }
});

test("YAML frontmatter stays valid for names with colons and quotes", () => {
  const name = 'Acme: "Pro"';
  const files = build(null, { slug: "acme-pro", name });
  const skill = files["skills/acme-pro-design-system/SKILL.md"];
  const fm = frontmatter(skill);
  assert.deepEqual(Object.keys(fm), ["name", "description"]);
  assert.equal(fm.name, "acme-pro-design-system");
  assert.equal(typeof fm.description, "string");
  assert.ok(String(fm.description).startsWith(`Use when building or restyling UI for ${name}`));
  assert.ok(!String(fm.description).includes("\n"));

  const rule = frontmatter(files[CURSOR_RULE_PATH]);
  assert.ok(String(rule.description).includes(name));

  assert.equal(yamlString('a: "b"\nc'), '"a: \\"b\\" c"');
  assert.equal(yamlString("back\\slash"), '"back\\\\slash"');
});

test("multi-line brand names collapse to one line in headings and frontmatter", () => {
  const files = build(COMPANION, { name: "Acme\nInc" });
  assert.match(files["AGENTS.md"], /^# Acme Inc design system$/m);
  assert.match(files["README.md"], /^# Acme Inc — /);
});
