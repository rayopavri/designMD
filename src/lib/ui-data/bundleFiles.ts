/**
 * Builds the files that go into a downloaded design-system bundle. Pure and
 * DOM-free (bundleZip.ts does the zipping and the download) so the contents
 * can be tested directly.
 *
 * Besides design.md / companion.md / README.md, the bundle carries files that
 * AI coding tools pick up on their own once the folder is unzipped into a
 * project root: a Cursor rule, AGENTS.md, CLAUDE.md and an Agent Skill.
 *
 * companionMd is null while the companion prompt is still a placeholder.
 * Every file must still make sense without it, and none may mention a
 * companion.md that isn't in the zip.
 */
import { INSTALL_STEPS } from "./installSteps";
import { toolLabel, type ToolId } from "./toolPref";

export type BundleFileArgs = {
  slug: string;
  name: string;
  version: string;
  designMd: string;
  /** null while the companion prompt is still a placeholder: leave it out. */
  companionMd: string | null;
  tool: ToolId;
};

/** Path inside the zip → file contents. */
export type BundleFiles = Record<string, string>;

export const CURSOR_RULE_PATH = ".cursor/rules/design-system.mdc";

const SKILL_NAME_MAX = 64;
const SKILL_DESCRIPTION_MAX = 1024;

/**
 * Agent Skill `name`: lowercase letters, digits and single hyphens, at most 64
 * characters. The words "anthropic" and "claude" are reserved in skill names,
 * so they are dropped.
 */
export function skillNameFromSlug(slug: string): string {
  const clean = (s: string) =>
    s
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/anthropic|claude/g, "-")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  const base = clean(slug);
  const withSuffix = !base
    ? "design-system"
    : base.endsWith("design-system")
      ? base
      : `${base}-design-system`;
  return withSuffix.slice(0, SKILL_NAME_MAX).replace(/-+$/g, "") || "design-system";
}

/**
 * A one-line, double-quoted YAML scalar. JSON string syntax is valid YAML
 * double-quoted syntax, so JSON.stringify escapes quotes and backslashes;
 * collapsing whitespace first keeps it on one line.
 */
export function yamlString(value: string): string {
  return JSON.stringify(value.replace(/\s+/g, " ").trim());
}

/** Single-line display name: brand names may carry newlines or odd spacing. */
function displayName(name: string): string {
  return name.replace(/\s+/g, " ").trim() || "this brand";
}

function skillDescription(name: string): string {
  const text =
    `Use when building or restyling UI for ${name}: pages, components, forms or prototypes that ` +
    `must match its colours, type, spacing and component rules from design.md.`;
  return text.length > SKILL_DESCRIPTION_MAX ? `${text.slice(0, SKILL_DESCRIPTION_MAX - 1)}…` : text;
}

const STARTER_PROMPTS = [
  "Using design.md, prototype a 3-step onboarding flow (welcome, profile setup, done) with consistent buttons, inputs and progress indicator.",
  "Restyle this page to match design.md without changing its copy or navigation.",
  "Build a settings form covering loading, empty and error states using only design.md tokens.",
];

function buildCursorRule(name: string, companionMd: string | null): string {
  const body = companionMd
    ? `Before writing or changing any UI, read @design.md (the ${name} design system: tokens, component anatomy, forbidden rules) and treat it as the source of truth. Then follow the rules below.\n\n${companionMd.trim()}\n`
    : `Before writing or changing any UI, read @design.md (the ${name} design system: tokens, component anatomy, forbidden rules) and treat it as the source of truth.\n`;
  return [
    "---",
    `description: ${yamlString(`${name} design system: read design.md before building or restyling UI`)}`,
    "globs:",
    "alwaysApply: true",
    "---",
    "",
    body,
  ].join("\n");
}

function buildAgentsMd(name: string, companionMd: string | null): string {
  const lines = [
    `# ${name} design system`,
    "",
    "`design.md` is the source of truth for visual design in this project: colours, typography, spacing, radii, shadows, component anatomy and forbidden patterns.",
    "",
    "- Read `design.md` before writing or changing any UI.",
    "- Use its tokens; don't invent new colours, fonts or spacing values.",
    "- If a request conflicts with `design.md`, follow `design.md` and say what you changed.",
  ];
  if (companionMd) {
    lines.push(
      "- Follow the design rules below whenever you build UI.",
      "",
      "## Design rules",
      "",
      companionMd.trim(),
    );
  }
  lines.push("");
  return lines.join("\n");
}

function buildClaudeMd(): string {
  return [
    "@AGENTS.md",
    "",
    "Read design.md before building or restyling any UI, and treat it as the source of truth for visual tokens.",
    "",
  ].join("\n");
}

function buildSkillMd(skillName: string, name: string, companionMd: string | null): string {
  const lines = [
    "---",
    `name: ${skillName}`,
    `description: ${yamlString(skillDescription(name))}`,
    "---",
    "",
    `# ${name} design system`,
    "",
    "Read `design.md` in this skill's folder first. It is the source of truth for colours, typography, spacing, radii, shadows, component anatomy and forbidden patterns; use its tokens and don't invent new values.",
    "",
  ];
  if (companionMd) {
    lines.push("## Design rules", "", companionMd.trim(), "");
  } else {
    lines.push(
      "When building or restyling UI, apply design.md section by section: pick colours from its palette, set type from its scale, space with its spacing base, and build components to its anatomy. Check the result against its forbidden rules before you finish.",
      "",
    );
  }
  return lines.join("\n");
}

function buildReadme(args: BundleFileArgs, skillName: string): string {
  const { version, companionMd, tool } = args;
  const name = displayName(args.name);
  const label = toolLabel(tool);
  // Without companion.md in the zip, drop the "paste the companion prompt"
  // step instead of telling people to paste a file that isn't there.
  const steps = INSTALL_STEPS[tool]
    .filter((step) => companionMd || !/companion prompt/i.test(step.t))
    .map((step, i) => ({
      n: String(i + 1),
      // Install steps name the skill folder generically; the README knows it.
      t: step.t.replaceAll("<name>", skillName),
      cmd: step.cmd?.replaceAll("<name>", skillName),
    }));

  const carries = companionMd
    ? "points the agent at `design.md` and carries the companion rules"
    : "points the agent at `design.md`";

  return [
    `# ${name} — UIUXskills design system (v${version})`,
    ``,
    `## What's in this folder`,
    ``,
    `- \`design.md\` — the brand spec (tokens, component anatomy, forbidden rules). Treat this as the source of truth your AI tool reads before generating UI.`,
    companionMd
      ? `- \`companion.md\` — the system prompt that teaches your AI tool how to use \`design.md\`. Paste it into the tool's system / custom instructions slot.`
      : `- The companion prompt isn't included: it wasn't ready when you downloaded. Check the page again later.`,
    `- \`${CURSOR_RULE_PATH}\` — a Cursor rule (always applied) that ${carries}.`,
    `- \`AGENTS.md\` — instructions for coding agents (Codex, Cursor, Claude Code and others); it ${carries}. If your project already has an AGENTS.md, append this one to it.`,
    `- \`CLAUDE.md\` — makes Claude Code load \`AGENTS.md\`. If your project already has a CLAUDE.md, add the \`@AGENTS.md\` line to it.`,
    `- \`skills/${skillName}/\` — an Agent Skill (\`SKILL.md\` plus its own copy of \`design.md\`). For Claude Code, move it to \`.claude/skills/${skillName}/\`; for Claude apps, zip the folder and upload it under Settings → Capabilities → Skills.`,
    `- \`README.md\` — this file: how to install in ${label}.`,
    ``,
    `Put these files at the top of your project, next to \`package.json\`, so coding tools find \`.cursor/\`, \`AGENTS.md\` and \`CLAUDE.md\` where they look for them. If unzipping made a new folder, move its contents up (\`.cursor/\` is hidden on a Mac: press Cmd+Shift+. in Finder to see it). You need only one Claude Code setup: \`CLAUDE.md\` or the Agent Skill, not both.`,
    ``,
    `## How to use this in ${label}`,
    ``,
    ...steps.map((s) => `${s.n}. ${s.t}${s.cmd ? `\n   - ${s.cmd}` : ""}`),
    ``,
    `## Starter prompts`,
    ``,
    ...STARTER_PROMPTS.map((p) => `- ${p}`),
    ``,
    `## Source`,
    ``,
    `Generated by UIUXskills · uiuxskills.com. An AI reconstruction for reference, not an official brand file and not affiliated with the brand.`,
    ``,
  ].join("\n");
}

export function buildBundleFiles(args: BundleFileArgs): BundleFiles {
  const { slug, designMd, companionMd } = args;
  const name = displayName(args.name);
  const skillName = skillNameFromSlug(slug);
  const companion = companionMd && companionMd.trim() ? companionMd : null;
  const withCompanion = { ...args, companionMd: companion };

  const files: BundleFiles = { "design.md": designMd };
  if (companion) files["companion.md"] = companion;
  files["README.md"] = buildReadme(withCompanion, skillName);
  files[CURSOR_RULE_PATH] = buildCursorRule(name, companion);
  files["AGENTS.md"] = buildAgentsMd(name, companion);
  files["CLAUDE.md"] = buildClaudeMd();
  files[`skills/${skillName}/SKILL.md`] = buildSkillMd(skillName, name, companion);
  files[`skills/${skillName}/design.md`] = designMd;
  return files;
}
