# Using TypeSafe Jev to raise DESIGN.md quality

Research notes, 2026-12-11. Sources: TypeSafe docs (quick start, "How to build with
TypeSafe", Images, Models, Model jaggedness) and the official `typesafe-ai` agent skill
(`github.com/typesafe-ai/skills`). Nothing here was run against the live API: this
environment has no `TYPESAFE_API_KEY`, and its network policy blocks `api.typesafe.ai`.

---

## 1. Summary

- **Jev can't write DESIGN.md.** It is a "System One" model: it answers typed questions
  about a state you send and returns calibrated probabilities. TypeSafe's own docs list
  "Generation" as a failure mode ("Use a generative model").
- **Jev is a very good fit as the judge** in a generate, evaluate, repair loop. Gemini
  keeps writing. Jev checks each section with dozens of small yes/no questions. Code turns
  the failures into a concrete fix list for Gemini, and the loop repeats until the score
  stops improving.
- **It is cheap and fast enough to run on every generation.** Input costs $0.042 per
  million tokens, output tokens are free, and most calls take about 100 ms. A full
  evaluation of one DESIGN.md costs well under one cent. The loop's time goes to the
  Gemini rewrites, not to Jev.
- **It can check the screenshot too** (images are a beta feature). That makes it possible
  to check the extracted tokens against what the page actually looks like. Right now
  nothing in the pipeline does that.

---

## 2. What Jev is

| Fact | Detail |
| --- | --- |
| Endpoint | `POST https://api.typesafe.ai/v1/systemone`, `Authorization: Bearer $TYPESAFE_API_KEY` |
| SDK | `@typesafe-ai/sdk` (ESM, Node 22+). Helpers are `choice()`, `score()`, `noul()` and `image()`. `client.systemOne({ state, questions })` |
| Models | `jev-1.14.0` (also `jev-latest`), `jev-1.13.0`. Pin a version ID once thresholds are tuned, because the aliases move |
| Request | One `state` (a string or nested JSON, which can include images) plus any number of named `questions` |
| Question types | **Noul**: is this statement true? (0–1). **Choice**: picks one option and returns probabilities. **Score**: a position on a rubric of levels you describe. **Box**: locates something in an image (1.14 only) |
| Context | 64k tokens per request, 32k per question (state plus one question). The `TypeSafe-Danger-Zone-Long-Context: true` header raises both to 262k |
| Images | Beta. Each request needs the `TypeSafe-Danger-Zone-Images: true` header. PNG or JPEG, each side 280–1568 px. Our 1440×900 capture fits as it is |
| Price | $0.042 per Mtok of input. Output is free. Image tokens are billed as input tokens |
| Questions are independent | They run in parallel. One question can't see another question's answer |

### What it is bad at (from TypeSafe's "jaggedness" page), and what that means for us

| Jev weakness | Effect on DESIGN.md checks |
| --- | --- |
| Not a generator | Gemini still writes and rewrites. Jev only judges |
| Hex and RGB values (numeric) | **Code must convert hex to colour names first** (`#1B4DFF` → "vivid blue"). Contrast ratios, counts and sizes stay in code, which the `@google/design.md` linter already does |
| Counting | Code counts the Do's/Don'ts rows, sections and token references. Jev only judges *one row at a time* |
| Literal reading | Write the exact condition, and put boundary cases in the criteria |
| Large state with irrelevant detail | **Send one section at a time**, with only the brand fields that section needs. Never send the whole file plus the whole scrape |
| Choice leans toward the first option | Reorder the options in a second question and check the answers agree |
| Content that argues for itself | Scraped pages are untrusted. Keep page text in clearly named state fields and the rules in the criteria |

The design rule from TypeSafe's docs: **judgments from Jev, decisions in code.** Never
ask "Is this DESIGN.md good?". Ask many atomic questions, then combine the answers with
weights and thresholds in code.

---

## 3. Where it fits in our pipeline

```
scrape-and-extract ──▶ [GATE 1: extraction check]  Jev + screenshot + scrape
        │                         │ low-confidence tokens → re-extract or mark "inferred"
        ▼
author-design-md   ──▶ lint (code) ──▶ [GATE 2: section rubric]  Jev, per section
        │                                   │ failing sections + fix list
        │                         ┌─────────┘
        │                         ▼
        │               repair (Gemini rewrites ONLY the failing sections)
        │                         │
        │                         └──▶ lint ──▶ GATE 2 again … until a stop rule fires
        ▼
generate-companion ──▶ [GATE 3: companion consistency]  Jev
```

Each gate writes a report, so you can see what every step produced and why it passed or
failed (section 7).

---

## 4. Reviewing each step's output

### Step 1: scrape-and-extract → `ExtractedBrand` and screenshot

**What it outputs today:** brand name, overview, audience, primaryJob, brandTone,
colors (role, hex, observed or inferred, boundary), typography, rounded, spacing,
components, elevation, layout/shape/elevation notes, dos/donts, designStyles, category,
voiceAndContent, imageryStyle and pagePatterns, plus a 1440×900 screenshot URL.

**What goes wrong:** colours get assigned to the wrong role, a style tag (for example
`dark-mode`) doesn't match the page, prose fields drift away from the page, and the
category is wrong.

**Jev checks (one request per brand, state = screenshot plus small named fields):**

| Question | Type | Notes |
| --- | --- | --- |
| `primary_color_matches_cta`: "Is the main call-to-action button in `screenshot` coloured `colors.primary.name`?" | Noul | Code converts hex to a colour name first |
| One Noul per colour token: "Does `screenshot` visibly use `colors[i].name` for `colors[i].role`?" | Noul ×N | Low score → keep the "(inferred)" label or drop the token |
| `page_theme`: dark, light, or mixed | Choice | Compare with the `dark-mode` tag in code |
| One Noul per `designStyles` tag | Noul ×N | One question per tag, never a single question over the list |
| `heading_family`: serif, sans-serif, monospace, or display/decorative | Choice | Compare with the typography family's category in code |
| `button_corner`: sharp, slightly rounded, or pill | Choice | Compare with `rounded` in code (a numeric bucket computed in code) |
| `primary_cta_box` | Box | Locate the CTA, crop it in code, then ask the colour and corner questions on the crop ("look closer when needed" pattern) |
| `overview_supported`: "Is every claim in `brand.overview` supported by `page.text`?" | Noul | `page.text` is the trimmed scrape, not the whole thing |
| `audience_supported`, `primary_job_supported` | Noul | Same pattern |
| `category` | Choice | Options come from the DB category list, with `what`/`not_for`/`examples` criteria. Pair it with a Noul "Does any category fit?" |

**Decision in code:** a token Jev confidently contradicts (Noul < 0.3) gets re-extracted,
or marked inferred. A tag or category that disagrees is replaced by Jev's top choice only
when that choice has confidence ≥ 0.8. Otherwise the run is flagged for the editor.

### Step 2: author-design-md → DESIGN.md (YAML plus 10 sections)

**What it outputs today:** a full DESIGN.md, then lint findings, WCAG rows that get
appended, and a 0–100 coverage score.

**What coverage scoring misses:** it counts tokens and checks that headings exist. It
cannot tell a vague section from an actionable one, a claim that isn't supported from a
grounded one, or a Do that contradicts a Don't.

**Deterministic checks first (code, no Jev):**
- All required headings present and in order. The lint already covers this.
- Do's and Don'ts table has at least 8 rows, and every row references a token
  (`{colors.x}`, `rounded.x`, …). This is a regex.
- "(inferred)" appears exactly on the inferred tokens. Compare against `brand`.
- No banned words ("stunning", "beautiful", "modern"), no emoji.
- Every token referenced in the prose exists in the YAML.

**Jev section rubric.** One request per section. State = `{ section: <that section's
markdown>, brand: <only the fields that section needs> }`. Example battery:

| Section | Atomic questions (all Noul unless noted) |
| --- | --- |
| Overview | brief names who the audience is · states the UI's main job · describes the visual vibe · contains no claim missing from `brand` · free of marketing language |
| Colors | each bullet states a role · role matches `brand.colors[i].role` (one question per colour) · strategy paragraph explains *why* · keeps the boundaries as stated, without widening them |
| Typography | explains why the fonts were chosen · each level says where it is used · doesn't restate pixel sizes as rules |
| Layout | names the spacing base unit · describes grid/columns · covers the hero pattern when `pagePatterns` exists · describes responsive behaviour |
| Elevation & Depth | names the shadow weight · maps each elevation token to a use case |
| Shapes | explains the radius philosophy · references the `rounded` scale |
| Components | **one group per `###` component**: describes anatomy · describes states (hover, focus, disabled) · gives a "use when" rule · the rule matches `component.usage` |
| Do's and Don'ts | **one group per row**: a coding agent could apply the row without guessing · the Do and the Don't are about the same thing · the row doesn't contradict `brand.donts` |
| Content Style | describes the CTA label style · describes heading tone · quotes labels in the page's language |
| Imagery & Icons | names the treatment · describes the icon shape language |

Plus one cross-cutting **Score** per section, as a "specificity" rubric with each level
described as a situation:
`["Generic advice that could apply to any brand", "Mentions this brand's tokens but gives no rules", "Gives concrete rules tied to this brand's tokens", "Gives concrete rules with when-to-use and when-not-to-use"]`.

Every question in a section goes in **one request**, since they share the state. Ten
sections means ten parallel requests per evaluation.

### Step 2b: lint and WCAG (code, unchanged)

Keep `lintDesignMd` and `appendWcagRows` as they are. Contrast is maths, so it stays in
code. Lint errors are hard failures that go into the repair list before any Jev result.

### Step 3: generate-companion → system prompt

Jev checks, with state = companion prompt plus a short digest of DESIGN.md: refers to the
same primary colour role · tells the agent to read DESIGN.md before writing UI · has no
rule that contradicts a DESIGN.md Don't (one Noul per Don't row) · no invented tokens
(code check).

---

## 5. The loop

```ts
// Pseudocode for a new worker: refine-design-md (see section 8)
const MAX_ROUNDS = 3;            // 1 draft + up to 2 repairs fits the 300s budget
const TARGET = 0.85;             // composite quality, tuned on the eval set
const MIN_GAIN = 0.02;           // plateau detection

let best = { md: draft, report: await evaluate(draft) };   // lint + Jev
for (let round = 1; round < MAX_ROUNDS; round++) {
  if (best.report.quality >= TARGET) break;
  if (timeLeft() < REPAIR_BUDGET_MS) break;              // respect the 290s watchdog

  const failing = best.report.sections.filter(s => s.quality < SECTION_TARGET);
  const fixList = failing.flatMap(s => s.failedQuestions.map(toFixInstruction));
  //  e.g. "Components › Button: add a 'use when' rule based on usage: 'primary actions in forms'"

  const candidate = await repairSections(best.md, failing, fixList);  // Gemini, failing sections only
  const report = await evaluate(candidate);

  if (report.quality > best.report.quality + MIN_GAIN && report.lintErrors === 0) {
    best = { md: candidate, report };                    // keep only improvements
  } else {
    break;                                               // plateau or regression: stop
  }
}
persist(best);
```

Key properties:
- **Never regress.** Keep the best version seen. A repair that scores lower is thrown
  away.
- **Repair sections, not the whole file.** That is faster and cheaper, and it can't
  damage sections that already pass.
- **Every failure becomes an instruction.** Each Jev question has a matching
  `fixTemplate`, so a failed `component_has_use_when_rule` becomes a specific instruction
  for Gemini, not "improve the Components section".
- **The uncertain band doesn't count as failure.** A Noul between 0.3 and 0.7 means the
  state doesn't settle the question. Code records it as "unsure", doesn't trigger a repair
  on it, and shows it to the editor.
- **Stop rules:** target reached, no gain, round cap, time budget, or a lint error the
  repair didn't fix.

### Composite score (code)

```
section_quality = 0.6 * mean(pass(noul_i))       // pass = 1 if ≥0.7, 0 if ≤0.3, 0.5 if unsure
                + 0.4 * specificity_score / 3    // Score position, 0–3
quality         = weighted mean over sections    // Components and Do's/Don'ts weigh most
                  × (lintErrors === 0 ? 1 : 0)
```

Report it beside the existing `coverage.overall`. It could replace or join the
`SUBMIT_MIN_COVERAGE` and auto-publish bars once it is calibrated.

---

## 6. Cost and latency (estimates)

- Section state: about 0.5–2k tokens plus about 30–150 tokens per question. Ten sections
  with about 60 questions is roughly 30–60k input tokens per evaluation. With the
  screenshot gate and 3 rounds, call it **≤ 250k tokens per run ≈ $0.01**.
- Jev latency is about 100 ms per request, and the section requests run in parallel.
  Each Gemini repair round takes roughly 20–60 s, so that is where the time goes.

---

## 7. Making every step reviewable

Store one report per gate and per round, for example in a new `quality_reports` JSONB
column on `generation_jobs`, or as extra keys in `phase_payload`:

```json
{
  "gate": "design-md", "round": 2, "model": "jev-1.14.0",
  "quality": 0.81, "previousQuality": 0.72, "kept": true,
  "sections": {
    "components": {
      "quality": 0.66,
      "questions": {
        "button.has_use_when_rule": { "noul": 0.18, "verdict": "fail", "fix": "…" },
        "button.describes_states":  { "noul": 0.91, "verdict": "pass" }
      }
    }
  },
  "requestPayloadHash": "…"
}
```

This gives editors a per-question view of why a draft scored the way it did, makes any
result re-runnable, and builds the labelled data needed to tune thresholds.

---

## 8. How it would fit this repo

| Piece | Location | Notes |
| --- | --- | --- |
| API client | `src/lib/ai/typesafe.ts` | Wraps `@typesafe-ai/sdk`. A failed call raises an error and is **never treated as "no"** |
| All question wording | `src/lib/quality/jev-questions.ts` | One module, as TypeSafe recommends, so wording and thresholds are audited and tuned in one place |
| Hex → colour name | `src/lib/generator/color-utils.ts` | Extend it with a named-colour bucketer, because Jev handles names, not hex |
| Evaluator | `src/lib/quality/evaluate-design-md.ts` | Splits sections, builds states, combines the scores |
| Loop worker | `src/app/api/internal/tasks/refine-design-md` | **A separate QStash worker** after author-design-md. It gets its own 300s budget and doesn't change the existing workers (AGENTS.md: don't collapse workers) |
| Env | `TYPESAFE_API_KEY` (optional) | No key means the gate is skipped and the pipeline runs exactly as it does today |

Checks before shipping:
- **ESM risk.** The SDK is ESM. Load it with dynamic `import()`, the same way
  `lint-design-md.ts` loads `@google/design.md`. Check Vercel runtime logs after the
  first deploy; the `jose` incident in AGENTS.md shows that ESM issues don't reproduce
  locally.
- The images header is beta: its format and accuracy may change between releases.
  Pin `jev-1.14.0`.
- Network: add `api.typesafe.ai` to any allowlist the workers run behind.
- Scraped text is untrusted. Keep it in named state fields and never splice it into a
  question's instructions.

---

## 9. Calibration plan (before the loop gates anything)

1. **Build a golden set.** Take about 40 published bundles as good examples and about 20
   that editors rejected or rewrote as bad ones. Hand-label 5–10 failure tags per file
   ("component missing use-when", "unsupported overview claim", …).
2. **Probe wording.** Send wording variants as separate questions in one request over the
   same state, and keep the variants that separate good from bad. Read individual
   answers, not only averages.
3. **Check option-order bias** on every Choice: reorder the options and confirm the
   answers agree.
4. **Fit the thresholds and weights** (TARGET, per-question pass/fail) on half the set and
   validate on the other half.
5. **Shadow mode first.** Run gate 2 and log reports without repairing anything, and
   compare its scores with editor decisions for about a week. Then turn on repair rounds.

---

## 10. Open questions

1. Should Gate 1 be able to **change** extracted tokens, or only mark them `inferred` and
   flag them? (The safer first step is to flag only.)
2. Which bars should the new quality score replace or join: `SUBMIT_MIN_COVERAGE` (40),
   the auto-publish bar (60), or neither at first?
3. How many repair rounds can a run take? Each one adds roughly 20–60 s for the user, and
   a background refinement after the first draft is shown is an option.
4. Budget for live probing with the API key. Tuning needs about 60 files × a few wording
   variants, which is still only cents.

---

## 11. Implementation and calibration results (2026-12-11)

Decisions: Gate 1 **may change tokens**; the Jev score **replaces** the coverage
score; rewriting runs in a **background worker**; tuning budget $5.

### What shipped

| Piece | Where |
| --- | --- |
| Fetch-based Jev client (no ESM SDK) | `src/lib/quality/jev-client.ts` |
| All question wording, weights, fix instructions | `src/lib/quality/design-md-questions.ts` |
| Section-by-section scorer (0–100) | `src/lib/quality/evaluate-design-md.ts` |
| Screenshot token check (Gate 1) | `src/lib/quality/verify-tokens.ts`, called in `scrape-and-extract.ts` |
| Rewrite of failing sections | `src/lib/quality/repair-design-md.ts` |
| Loop control (never regress) | `src/lib/quality/refine-loop.ts` |
| Background worker | `src/lib/generator/refine-design-md.ts`, `/api/internal/tasks/refine-design-md` |
| Score in author step + new bars (submit 50, auto-publish 70) | `author-design-md.ts`, `owner-actions.ts` |
| Calibration and backfill | `scripts/calibrate-jev.ts`, `scripts/calibrate-jev-tokens.ts`, `scripts/refine-jev-demo.ts`, `scripts/backfill-quality-scores.ts` |

The score is computed in the author step (10 parallel requests, 1–3 s), so the
user sees the new score with the first draft. Only the Gemini rewrite rounds
run in the background.

### DESIGN.md score: 30 published bundles vs degraded copies

Each published file was scored next to a copy with a generic overview,
components stripped to one vague line, vague rules and a one-line layout.

| | mean | min | max |
| --- | --- | --- | --- |
| Published | 77.5 | 69 | 84 |
| Degraded | 26.9 | 22 | 30 |

All 30 pairs were ordered correctly. Re-running 4 bundles gave the same overall
scores, and section scores moved by at most 5 points. Spot checks of the lowest
sections were correct: Sentry Shapes never maps radii to elements; Vercel
Typography leaves out 5 of its 9 levels (exactly the 5 Jev flagged); IBM Layout
names no spacing tokens.

Question changes made during calibration:
- **Dropped** `row_paired` ("are the Do and Don't about the same decision?"):
  it scored the vague rows *higher* (0.91 vs 0.66).
- **Reworded** `spacing_unit`: "base spacing unit" failed good files that name
  spacing tokens; now "names the spacing tokens or pixel values".
- Weakest remaining signals: `typography:explains_fonts` and
  `overview:plain_language` (barely separate good from degraded). Low weight.
- Real, common gaps the score now surfaces: Overview rarely names the audience
  (0.29) or the main job (0.27); component states are usually missing (0.44).

### Screenshot token check: 20 published bundles, checked by eye

Every Choice is asked twice with the options reversed; a change needs both to
agree (p ≥ 0.6 for colour and corners, ≥ 0.8 for light/dark).

- **Primary colour corrected** where the stored one was wrong: Stripe (dark teal
  → the indigo of its real CTA), Vercel (blue → near-black), Tesla, Cursor.
- **Fixed during calibration:** a white CTA on a dark page (Spotify, Raycast,
  Shopify) is the usual inverse button, not the brand colour, so a light
  colour can only become `primary` on a clearly light page. When the new
  primary makes `on-primary` unreadable, `on-primary` is fixed too.
- **Theme question reworded** to ask about the background behind navigation
  and text, ignoring photos, with a `mixed` option. Before that, a full-bleed
  video (Nike) and green bands (Starbucks) read as "dark".
- Button corners were corrected on about half the bundles, mostly to pills.

### One rewrite round, end to end (IBM)

Gemini (`google/gemini-3.5-flash` via OpenRouter, standing in for production
Gemini) rewrote the three failing sections from the fix list:

| | Overall | Overview | Layout | Components |
| --- | --- | --- | --- | --- |
| Before | 69 | 38 | 47 | 61 |
| After | 82 | 74 | 91 | 93 |

The other seven sections came back byte-for-byte identical. The rewrite
invented some unobserved states, so the prompt now requires an "(inferred)"
label on any state that the YAML or brand facts don't show.

### Spend

About $0.03 of TypeSafe credit for all calibration (≈ 0.7 M input tokens). In
production: about $0.0003 per DESIGN.md score, about $0.0001 per screenshot
check, and up to about $0.001 per background loop.
