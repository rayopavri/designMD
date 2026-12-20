import type { ToolId } from "./toolPref";

export type InstallStep = { n: string; t: string; cmd?: string };

export const INSTALL_STEPS: Record<ToolId, InstallStep[]> = {
  claude: [
    { n: "1", t: "Create a new Project in Claude and open Project Instructions", cmd: "Projects → New project → Instructions" },
    { n: "2", t: "Paste the design.md spec as project knowledge" },
    { n: "3", t: "Paste the companion prompt as the project's custom instructions" },
    {
      n: "4",
      t: "Using Claude Code? Put the zip's files at the top of your project: CLAUDE.md loads AGENTS.md, which points Claude at design.md",
      cmd: "For the skill, move skills/<name>/ to .claude/skills/<name>/",
    },
  ],
  cursor: [
    { n: "1", t: "Download the zip and put its files at the top of your project", cmd: ".cursor/rules/design-system.mdc + design.md" },
    { n: "2", t: "Cursor applies .cursor/rules/design-system.mdc to every request: it points the agent at design.md" },
    { n: "3", t: "Check it's listed under Cursor Settings → Rules", cmd: "Settings → Rules → Project rules" },
    { n: "4", t: "Use @design.md in Cursor chat to anchor every generation" },
  ],
  lovable: [
    { n: "1", t: "Open the Lovable project settings → Custom prompt" },
    { n: "2", t: "Paste the companion prompt into the custom instructions" },
    { n: "3", t: "Upload design.md as a project attachment" },
    { n: "4", t: "Reference design.md by name in every Lovable prompt" },
  ],
  figma: [
    { n: "1", t: "In Figma Make, open the design system panel" },
    { n: "2", t: "Paste design.md into the tokens import" },
    { n: "3", t: "Set the companion prompt as the generator's system prompt" },
    { n: "4", t: "Generate — Figma Make will honor the declared tokens" },
  ],
};
