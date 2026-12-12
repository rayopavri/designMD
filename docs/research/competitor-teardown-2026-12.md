# Competitor teardown: what helps an agent build better UI

Research notes, 2026-12-12. Compares our DESIGN.md + companion prompt with five
competitors, from their detail pages, raw DESIGN.md files, SKILL.md files, exports
and MCP/CLI docs. Pages read:

| Site | What it is | Pages opened |
| --- | --- | --- |
| **designmd.cc** | URL → measured DESIGN.md + SKILL.md, 61 benchmarks | Stripe, Linear, Vercel benchmarks; raw `/benchmarks/stripe.json`; SKILL.md; CLI; MCP |
| **designmd.co** | Catalog of 113 free / 3,900 Pro brand systems + MOTION.md, blocks, MCP, conformance grading | Stripe, Linear, Duolingo (full DESIGN.md from the RSC payload); Stripe MOTION.md; Taste Skill; /pro; /certify; /styles |
| **mydesignmd.com** | URL → 8-artifact "package" by specialist agents | Supermemory, Wattpad, Basedash (all artifacts via their open job API) |
| **getdesign.md** | VoltAgent's 135-brand library + DESIGN.md Pro website builder | Stripe, Linear DESIGN.md; Pro builder; a template; MCP |
| **designmd.app** | 759 *style* (not brand) DESIGN.md files + per-agent setup guides | Swiss, Brutalist, Aurora; Claude Code guide |

Earlier notes on designmd.me, Refero and context.dev are in
`comprehensive-design-md-extraction.md`.

---

## 1. Where we already lead

None of the five does all of these. Keep them:

- **Contrast computed by code.** designmd.co's model wrote "≈ 47:1" (the maximum is 21) and
  Stripe purple "≈ 4.8:1" (actually 6.19). Our ratios come from `measure-analysis.ts`.
- **One source of truth for values.** We build the YAML in code and the model writes only
  prose. designmd.co, designmd.cc and mydesignmd all ship prose that contradicts their own
  YAML or their second file (Display 48/300 in DESIGN.md vs 40/700 in SKILL.md; motion
  120/400/1200ms in DESIGN.md vs 150/280/400ms in MOTION.md).
- **Locale handling.** designmd.cc crawled Stripe from a French IP and wrote "CTAs MUST read
  'Démarrer maintenant'" into an English skill. We detect page language and keep quotes verbatim.
- **Observed/inferred labels per token, plus a judge loop (Jev).** Only mydesignmd attempts
  grounding, and its `grounding.json` reports 0 rejected claims while citing "Research" as
  evidence.
- **Copy voice from quoted copy, accessibility deviations, Brand Assets section.** designmd.co
  and designmd.cc have no voice section in the DESIGN.md. Nobody has a brand-assets section.

## 2. Ideas worth taking, ranked by value to the agent

### High value, low effort (prompt or assembly changes)

1. **`## Known Gaps` section.** getdesign (Linear) and mydesignmd both end with an explicit
   list such as "Form-field error styling is not visible on the inspected pages", "Light mode is
   not documented", "Font licensing: unknown", plus the rule "do not silently fill". We already
   compute `absent[]` in `measure-analysis.ts` and know what we never capture (mobile, dark
   theme, form/error states, pages beyond the subpages). Today that list only feeds prose.
   A dedicated section tells the agent to *ask or stay conservative* rather than invent. Write it
   in code from `absent` plus a fixed "not captured" list, so the model cannot pad it.

2. **Consequences on Don'ts.** getdesign's best rows explain the cost of breaking them:
   "Don't bump display weight above 300 — at 400 the brand's editorial air collapses." An agent
   that knows *why* generalises better to components the spec never mentions. Add a "Why" clause
   (or third column) to our Do's/Don'ts table, drawn only from measured facts.

3. **Per-colour "avoid" list beside "use for".** mydesignmd writes each colour as
   "use for CTA buttons; active nav; focus indicators; **avoid** large background fills; body
   text". We write the observed scope ("keep it to …") but no avoid list. Generate the avoid list
   in code where it is mechanical: a colour failing AA on the canvas → "avoid for body text";
   accent with tiny painted area → "avoid large fills". Leave prose-only avoids out.

4. **Agent quick reference + iteration guide inside the DESIGN.md.** designmd.cc, getdesign and
   mydesignmd all end with an "Agent Prompt Guide" / "Iteration Guide": a 6–10 line cheat sheet
   (primary CTA, canvas, ink, display/body fonts, base radius, base spacing) plus working rules:
   "one component at a time", "add new variants as separate entries", "run
   `npx @google/design.md lint DESIGN.md` after edits". Many users drop in only DESIGN.md and
   never paste the companion prompt, so a short version of the companion's rules belongs in
   the file itself. Build the quick reference from YAML in code.

5. **Task → section map and the precedence rule** (mydesignmd SKILL.md):
   "Frontmatter wins for values; prose wins for intent", plus a table such as "building a
   form → Components, Accessibility, Content Style". Add both to the companion prompt's
   "How to use design.md". Also adopt "a component with only a default state is incomplete" and
   "mark missing values `/* TODO: not in DESIGN.md */`" (designmd.cc / mydesignmd).

6. **Testable quality gates.** designmd.cc's SKILL.md ends with checks an agent can run on its
   own output: "No color appears that is not in the palette", "every interactive element has
   hover, focus-visible and disabled", "touch targets ≥ 24×24". Check that the companion's
   "Self-check before output" is phrased as pass/fail gates like these.

7. **Font features as tokens.** getdesign's Stripe typography carries `fontFeature: ss01` on
   display roles and a `body-tabular` role with `tnum`. Agents reproduce the feel only if told.
   We already measure `fontFeatureSettings` (`measure-page.ts:276`). Check it reaches the YAML
   and the Typography prose, and add a tabular-numbers role when `tnum` is measured.

### High value, medium effort (measurement or pipeline changes)

8. **Filter interaction-state rules to real, visible components.** See section 3. This is a
   correctness fix, not a feature.

9. **Signature components as buildable recipes.** getdesign's Stripe file has a "Signature
   Components" subsection (Gradient Mesh Backdrop, Composited Dashboard Mockup, Tabular-Figure
   Money Type), each with construction notes. Our Overview has a one-sentence "signature moment"
   that names the element only. Expanding it into a recipe (layers, tokens, where it appears)
   addresses the main reason AI output looks generic: the agent rebuilds the tokens but not the
   one thing that makes the brand recognisable. Ground it in the screenshot + measured CSS
   (gradients, backdrop-filter, large display sizes).

10. **Page blueprint: per-section treatment.** mydesignmd's `sectionMap` records each page
    section's role, background, text and border colour, and layout (e.g. "hero: dark canvas, centred,
    media right; features: white, 3-col cards; CTA band: primary fill"). We record section
    *order* (`pagePatterns`). Measuring each top-level section's computed background and column
    count in `measure-page.ts` would let the agent compose whole pages with the right rhythm of
    light/dark bands, which current DESIGN.md files rarely describe.

11. **Measured layout tokens.** mydesignmd's Basedash output has `max-content-width: 1104px`,
    `section-vertical-padding: 96px`, `grid-column-count: 12`. designmd.cc admits it does not
    measure grids and falls back to defaults. We measure `maxWidths` but not section padding or
    grid columns. Both are cheap to measure (padding of top-level sections; `grid-template-columns`
    track count on large grids).

12. **Motion recipes, not just tokens.** designmd.co's hand-written MOTION.md is the richest
    agent-facing motion doc seen: a duration table by use ("280ms: modal, dropdown, panel"), and
    enter/exit recipes ("enter: opacity 0→1, translateY 12px→0, 280ms ease-out; exit: …"), plus
    rules ("no springs in financial UI"). Our Motion section lists durations, easing and
    reduced-motion. Where the CSSOM gives transitions per selector, we could group them into
    recipes by component (dropdown, modal, button hover). Only write recipes we measured.

13. **Mobile measurement.** No competitor measures a second viewport. designmd.cc presents
    generic "collapsing strategy" boilerplate as fact, and getdesign's breakpoints are rounded
    guesses. One light 390px capture (already item 4 in the earlier doc) is still the clearest way
    to lead on Responsive.

### Distribution and product (not output quality, but drives use)

14. **More export targets.** designmd.co exports shadcn `globals.css` (`:root` + `.dark`, chart
    and sidebar vars), Tailwind, CSS vars, JSON, WordPress theme.json and Elementor.
    getdesign's MCP `export_tokens` offers Tailwind, shadcn and CSS. We have Tailwind v3/v4 and
    DTCG. The two most-used missing targets are **shadcn theme CSS** and **plain CSS variables**.
    Don't synthesise a `.dark` block unless a dark theme was measured (designmd.co invents one).

15. **MCP server + CLI.** designmd.cc (`npx @designmdcc/cli stripe.com > DESIGN.md`, MCP
    `designmd_extract`/`designmd_tokens`), getdesign (`npx getdesign add stripe`, MCP
    `search_designs`/`get_design`/`export_tokens`) and designmd.co (32 MCP tools) all meet
    the agent inside the editor. A minimal read-only MCP server (search, get, export) on top of
    `/api/bundles` and the gate would match them.

16. **Conformance check ("certify").** designmd.co scores a pasted page or live URL against a
    brand's tokens (colour, type, radius, spacing, shadow, 0–100) with fix hints. We already have
    the parts (measurement script + Jev). Grading the *agent's output* against the bundle closes
    the loop the product promises.

17. **Per-agent setup snippets.** designmd.app and designmd.cc ship copy-paste lines for
    `CLAUDE.md`, `.cursor/rules/*.mdc`, `.windsurfrules`, `copilot-instructions.md`, `AGENTS.md`.
    Example: "Follow strictly the rules in @DESIGN.md for all UI generation. Do not invent colors,
    fonts, or spacing outside the design system." Cheap to add next to Copy/Download.

## 3. Mistakes they make that we must not

| Mistake | Who | Our status |
| --- | --- | --- |
| Interaction states taken from cookie-banner / chat-widget CSS (Stripe primary button "active" from `.CookieSettings_…__Button:active`, hover from `.UniversalChatCtaCard__cta`) | designmd.cc | **Exposed.** `measure-page.ts:420-424` keeps up to 60 state rules matching `COMPONENT`, in stylesheet order, with no filter for consent/third-party selectors and no check that the selector matches a visible element. `measure-analysis.ts:737` then passes the first 8 through. Fix: drop selectors matching consent, cookie, chat, intercom, onetrust or drift patterns, and keep a rule only if `document.querySelector(sel without pseudo)` hits a visible element |
| Prose values that contradict the YAML or a second file | designmd.co, designmd.cc, mydesignmd | Partly guarded (YAML in code). A cheap lint (every px/hex/ms in prose must exist in the YAML or measurements) would catch the rest |
| Semi-transparent tints (`#0562ef1a`) or a float-max radius (`3.40282e38px`) promoted to brand tokens | mydesignmd | Check `color-utils.ts` rejects alpha < ~0.9 as role tokens, and clamp radius to 9999px |
| Breakpoint list padded with `prefers-reduced-motion`/pointer queries, or capped at 10 | designmd.cc | Verify we only count width queries |
| A synthesised `.dark` block when no dark theme was seen | designmd.co | Never emit one; say "light only" in Known Gaps |
| Invented stats in previews ("10B+ memories", "Revenue +34%") and placeholder pricing | mydesignmd, getdesign | Keep previews token-only |
| Ads or product blocks injected into previews | getdesign | — |
| Boilerplate rules shipped verbatim across every file, conflicting with the tokens ("No pure black" in a #000 system) | designmd.app | We don't ship global boilerplate; keep it that way |
| "Theme: Light" header on a near-black UI | designmd.co | Ours comes from the measured canvas luminance; keep it |

## 4. Section structures side by side

| Ours | designmd.cc | designmd.co | mydesignmd | getdesign |
| --- | --- | --- | --- | --- |
| YAML (colors, typography, rounded, spacing, motion, components) | YAML in SKILL.md only | YAML (+ shadows, motion, breakpoints) | YAML (+ sectionMap, buildTokens) | YAML (+ fontFeature) |
| Overview | Visual Theme & Atmosphere | Rationale; Visual Theme | Overview (+ Non-negotiables) | Overview (+ Key Characteristics) |
| Colors | Color Palette & Roles | Color System | Colors (use for / avoid) | Colors (Source pages note) |
| Typography | Typography Rules (table) | Typography | Typography (table) | Typography (table, font substitutes) |
| Layout | Layout Principles | Spacing & Layout | Layout (+ Section Treatment Map) | Layout |
| Elevation & Depth | Depth & Elevation (+ z-index) | — | Elevation & Depth | Elevation & Depth |
| Shapes | (in Layout) | — | Shapes | Shapes |
| Components (state tables) | Component Stylings (full CSS, all states) | Components & Patterns (hedged guesses) | Components (recipes + patterns) | Components + **Signature Components** |
| Do's and Don'ts | Do's and Don'ts | — | Do's and Don'ts | Do's and Don'ts (with reasons) |
| Motion\* | — (JSON only) | Motion & Interaction; separate MOTION.md | (in Elevation) | — |
| Responsive\* | Responsive Behavior | — | Responsive Behavior | Responsive Behavior |
| Accessibility\* | (SKILL.md gates) | Accessibility | — | — |
| Content Style | (SKILL.md Writing Tone) | — | Voice line | — |
| Imagery & Icons | — | — | Photography & Media | (Photography Geometry) |
| Brand Assets & Channels\* | — | — | — | — |
| — | **Agent Prompt Guide** | — | **Iteration Guide, Known Gaps, Agent Prompt Guide**, Similar Brands, Quick Start | **Iteration Guide, Known Gaps** |

\* written only when measured.

## 5. Review by Codex and Jev (2026-12-12)

Both reviewed sections 1–4 with an evidence pack: this note, the cited code
(`measure-page.ts` state collection and typography, `measure-analysis.ts` absences, the
authoring and companion prompts) and verbatim competitor excerpts. Codex
(`gpt-5.3-codex`, high reasoning) wrote a free-text review. Jev (`jev-1.14.0`) answered
calibrated questions on each recommendation: impact on agent output (score 1–5), whether
it can be derived from measurement (P), whether competitor evidence supports it (P), and
whether the risk of misleading content is low (P).

### Findings

- **State-rule contamination is real** (Codex: confirmed; Jev 0.72). Codex added that the
  bias is two-stage: up to 60 rules in stylesheet order, then only the **first 8** reach the
  author (`measure-analysis.ts:737`). It judged the proposed denylist + `querySelector`
  check right in direction but **not sufficient**: denylists go stale, and a visible match does
  not make an element a primary component. Better fix: start from visible interactive elements
  (buttons, links, form controls, ARIA roles); exclude overlays by ancestor and geometry
  (fixed position, high z-index, consent/chat roots); match rules with `element.matches()`; keep
  the top N per component × state bucket instead of the first 8 overall; keep the selector
  as provenance.
- **Competitor facts.** Confirmed by Codex: the 47:1 and 4.8:1 contrast errors, the French
  CTAs, "nothing inferred from screenshots" vs 14 "(inferred from screenshot)" values. Jev
  confirmed the cookie-banner state sources (0.92). It stayed unsure on 47:1 (0.48), which is
  arithmetic and outside what Jev is for. Codex marked some claims "unsupported" only because
  the pack lacked the lines. Re-checked in the repo and scrapes: contrast is computed in code
  (`contrastRatio`, `measure-analysis.ts:251,529`); language handling exists
  (`generate-design-md.ts:738`); designmd.cc's Stripe display is 48px/300 in DESIGN.md vs
  40px/700 in SKILL.md; neither designmd.cc's nor designmd.co's DESIGN.md has a voice section.
  The "French IP" cause stays a guess.
- **Correction.** "We don't measure section padding or grid columns" is too strong: they are
  measured globally among all paddings, just not per section.

### Missed by the report (from Codex, checked)

1. **Blocked stylesheets lower confidence.** `css.blocked` is counted but not surfaced. When
   many sheets are cross-origin, absences ("no dark theme", "no focus styles") are uncertain.
   Known Gaps must say so.
2. **New sections vs the fixed heading contract.** Known Gaps and the quick reference should be
   appended in code after the model's sections, not added to the model's checklist.
3. **The "at least 8 Do/Don't rows" rule invites filler** on sparse brands. Allow fewer rows
   when evidence is thin.
4. **`STATE_PROPS` misses `cursor`, `pointer-events` and `border-width`**, so disabled and
   interactive states are under-captured.
5. **Context-split motion policy** (designmd.co: no springs in Dashboard/Checkout, springs
   allowed in marketing demos) is a reusable pattern for Motion.

### Scores per recommendation

| # | Recommendation | Codex verdict | Codex effect | Jev impact (1–5) | Jev measurable | Jev low-risk |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Known Gaps | Do now | High | 2.90 | 0.93 | **0.68** |
| 2 | Why on Don'ts | Change | Med | 3.01 | 0.61 | 0.42 |
| 3 | Avoid lists | Do now | Med | 2.80 | 0.88 | 0.59 |
| 4 | Quick ref + iteration guide | Change | High | 3.01 | 0.81 | 0.48 |
| 5 | Section map + precedence | Do now | High | 3.11 | 0.49 | 0.42 |
| 6 | Pass/fail gates | Change | Med | 3.23 | 0.75 | 0.41 |
| 7 | Font features / `tnum` | Do now | Med–High | 2.49 | 0.91 | 0.48 |
| 8 | State-rule filter | Do now | High | 2.67 | 0.89 | 0.44 |
| 9 | Signature recipes | Later | High | 3.30 | 0.72 | 0.46 |
| 10 | Page blueprint | Later | Med–High | 3.16 | 0.83 | 0.41 |
| 11 | Layout tokens | Later | Med | 2.77 | 0.93 | 0.53 |
| 12 | Motion recipes | Later | Med | 3.17 | 0.80 | 0.41 |
| 13 | Mobile measurement | **Do now** | High | 2.65 | 0.87 | 0.47 |
| 14 | More exports | Later | Low | 3.28 | 0.87 | 0.42 |
| 15 | MCP + CLI | Later | Low | 2.77 | 0.73 | 0.35 |
| 16 | Conformance check | Later | Med | 3.28 | 0.85 | 0.38 |
| 17 | Setup snippets | Later | Low | 3.25 | 0.50 | 0.51 |

How to read Jev: impact scores sit in a narrow 2.5–3.3 band (confidence 0.43–0.81). The
column separates weakly and is a tie-breaker, not a ranking. The useful signals are the
"measurable" column (items 5 and 17 rely most on model judgement) and low-risk (only Known
Gaps clearly clears 0.5 among the content changes). Jev rated items 2 (0.21), 5 (0.37), 8
(0.34) and 10 (0.22) low on competitor evidence. That is fair: their support is our own code
or a single competitor. For item 8 the evidence is our own bug, not a competitor feature.

### Codex's changes to the recommendations

- **2:** only measurable reasons (contrast, measured weight range, frequency); otherwise none.
- **4:** append in code, outside the model-written sections.
- **5:** one explicit chain: product team's files > YAML > prose > inference.
- **6:** pass/fail checklist; the current short self-check can't hold it.
- **7:** mint a `tnum` role only above a frequency threshold, on numeric text.
- **13:** promoted to "do now": the largest lift that no competitor has.
- **14:** never synthesise `.dark`.

## 6. Order of work (after review)

1. **State-rule extraction redesign** (`measure-page.ts`, `measure-analysis.ts`): element-centric
   matching, overlay exclusion, per component × state buckets, add `cursor` / `pointer-events` /
   `border-width` to `STATE_PROPS`.
2. **Known Gaps, built in code**: `absent[]` + fixed not-captured list + blocked-stylesheet share.
3. **One 390px measurement pass** with a strict time budget and a non-fatal fallback.
4. **Companion prompt**: precedence chain, task → section map, pass/fail gates; relax the
   8-row Do/Don't minimum.
5. **Font features + `tnum` role**, then a code-built quick reference appended to DESIGN.md and
   mechanical avoid lists.
6. Later: signature recipes, page blueprint, per-section layout tokens, motion recipes with
   context split, shadcn/CSS exports, MCP/CLI, conformance check, setup snippets.

Run `pnpm bench` before and after items 1–5 and compare Jev scores.

Raw scrapes used for this note were kept in the session scratchpad, not the repo.
