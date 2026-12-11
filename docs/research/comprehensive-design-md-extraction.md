# Extracting a comprehensive DESIGN.md from a website

Research notes, 2026-12-11. Covers how to pull brand, typography, copy style, imagery,
design system, tokens, components, motion, responsive behaviour, accessibility and
brand/marketing/social guidance from a live site, and turn it into a DESIGN.md an AI
coding agent can follow.

Sources read for this: designmd.me, styles.refero.design (gallery + the Brex style
page), context.dev (home, Brand API, Styleguide API), the installed
`@google/design.md@0.4.0` spec and linter, `@mendable/firecrawl-js@4.32` types, and this
repo's `src/lib/ai/firecrawl.ts`, `src/lib/ai/gemini.ts`,
`src/lib/generator/extract-computed-styles.ts` and `src/lib/ai/generate-design-md.ts`.
Animation-library fingerprints (section 5.9) come from general knowledge of those
libraries, not from a source read here. Check each one against a real site before
relying on it.

---

## 1. Summary

1. **Measure, then interpret.** The best tools measure values in a real browser
   (`getComputedStyle`, CSS variables, element boxes) and only then ask a model to *name
   and explain* them. A model reading a screenshot is good at "warm editorial, one orange
   accent". It is bad at "14px / 1.5 / -0.01em". Every number in the DESIGN.md should
   come from a measurement, and every adjective from the model.
2. **This pipeline's biggest gap is measurement.** `extract-computed-styles.ts` parses
   `<style>` blocks and inline `style=` out of the static HTML. It never sees external
   stylesheets resolved, cascade results, hover/focus states, other breakpoints or
   running animations. Firecrawl's `branding` format partly covers for this, but it is a
   black box with a fixed shape.
3. **The fix fits the existing architecture.** Firecrawl v2 (SDK 4.32, already a
   dependency) supports an `executeJavascript` action whose return value comes back in
   `actions.javascriptReturns`. One measurement script, run in the browser we already
   pay for during scrape-and-extract, can return computed tokens, component styles,
   state styles, motion data, library fingerprints and contrast pairs. No Playwright on
   Vercel needed.
4. **Crawl 4–6 page types, not one.** Home alone misses forms, tables, docs typography,
   long-form copy and pricing components. designmd.me advertises multi-page crawling;
   Refero's specs clearly draw on more than one page.
5. **Extend DESIGN.md with extra sections.** The spec defines 8 sections and says
   unknown `##` headings must be preserved. Tested locally: `## Motion` and
   `## Accessibility` lint clean before and after `## Do's and Don'ts`. Add Motion,
   Responsive, Accessibility, Iconography and Brand Assets & Channels next to the
   existing Content Style and Imagery & Icons.
6. **Be honest about what a website can't show.** Marketing and social-media guidelines
   are rarely on the product site. Look for `/brand`, `/press`, `/media-kit` and
   `brand.*` subdomains, and fall back to OG images and linked social profiles. Label
   everything inferred as inferred, so the agent doesn't treat a guess as a rule.

---

## 2. What the reference products do

| Product | Input | Method (as advertised) | Output | Takeaways for us |
| --- | --- | --- | --- | --- |
| **designmd.me** | URL, multi-page | "Crawl the site's key pages and read every computed style" | DESIGN.md + HTML specimen page + Figma variables/styles; AI "Remix" | Computed styles from several pages. Named roles per color (`canvas`, `surface`, `border`). Breakpoints as a section. Elevation levels with real shadow strings. Component state specs (`focus: #1F6FEB border · 3px ring rgba(...)`). Per-brand Do's/Don'ts that name a token ("Reserve Copilot Purple for AI features"). Phone sizes only "where measured" — they crawl at mobile widths |
| **Refero Styles** | Curated sites (2,000+) | Screenshots + style analysis, human-curated | DESIGN.md, Tailwind v4, CSS variables, design tokens | A one-line **metaphor** ("White concrete, single ember") plus a paragraph mood. **Every color gets a role sentence** ("the workhorse gray for any paragraph that isn't a heading"). A type scale with a detected ratio ("Minor Third (1.2) from 14px base"). Per-font sizes, weights, tracking by size, **fallback font**. `font-feature-settings` noted. Spacing as purpose → value (section gap, card padding, max width, density). Radius per element. Do's/Don'ts tied to exact tokens. Several export formats from one source |
| **Context.dev** | Domain | Brand API (logos with mode/type/colors, colors, socials, slogan, address, key-page links) + separate Styleguide API (colors, typography, spacing, shadows, radii, components) | JSON | Split **brand identity** (logo variants, light/dark mode, social links, slogan) from **styleguide** (tokens). Logo objects carry mode and dominant colors. It discovers key pages (pricing, careers, privacy), which is useful for picking pages to crawl |

What none of them visibly does well: motion beyond durations, accessibility audit,
responsive behaviour beyond breakpoint numbers, copy guidelines, and marketing/social
guidance. That is where a comprehensive spec can stand out.

---

## 3. Where this repo is today

| Area | Today | Gap |
| --- | --- | --- |
| Capture | Firecrawl: markdown, html, 1440×900 screenshot, `branding`, overlay-dismiss actions | One page, one viewport, no state capture |
| Tokens | `branding` + static-HTML CSS parse (`--vars`, hex tallies, Tailwind class names, font-family) | External CSS, cascade, computed values, usage frequency per element role |
| Colors | Name, hex, rationale, boundary | No role-by-usage evidence, no contrast pairs |
| Typography | Family, size, weight, line height, tracking | No measured scale ratio, fallbacks, `font-feature-settings`, font source (Google/Adobe/self-hosted), variable axes |
| Components | bg, text, typography, radius, padding, size, border, usage | No hover/focus/active/disabled states, no inventory beyond what the model notices |
| Motion | `{name, value}` list | No easing curves, framework detection, scroll behaviour or reduced-motion support |
| Responsive | One `responsiveNotes` string | No breakpoints from `@media`, no mobile capture |
| Accessibility | Nothing | No contrast, focus visibility, target size, landmarks, alt-text coverage, reduced motion |
| Copy | `voiceAndContent` (CTA style, heading tone, density) → `## Content Style` | Short. No vocabulary, casing rules, number/date formats, sample lines |
| Imagery | `imageryStyle` enum + notes → `## Imagery & Icons` | No icon-set detection, illustration style or photo treatment details |
| Brand / marketing / social | Logo extraction (`logo-extract.ts`) | No logo variants, OG/social image style or press/brand-page discovery |

---

## 4. Core method: evidence tiers

Tag every extracted fact with where it came from. The author model writes rules only
from the higher tiers and phrases the lower ones as guidance.

| Tier | Meaning | Example | How the DESIGN.md phrases it |
| --- | --- | --- | --- |
| **measured** | Read from the rendered DOM / computed style | Button radius 12px on 9/9 buttons | Token + rule ("All buttons use `rounded.md` (12px)") |
| **declared** | The site's own source says so: CSS variable names, Tailwind config, design-system docs, `/brand` page | `--color-ember: #ff5900` | Token name taken from the variable |
| **inferred** | Model judgement from screenshot or copy | "Feels clinical, precise" | Prose in Overview / Content Style, not a hard rule |
| **absent** | Looked for, not found | No dark mode stylesheet | Said plainly ("No dark theme observed") so the agent doesn't invent one |

This also gives a quality signal. The share of tokens that are measured or declared is
a good number to show beside each bundle.

---

## 5. Extraction by domain

Each row: where the signal lives → technique → what goes in the DESIGN.md.

### 5.1 Brand identity
- **Signals:** `<link rel=icon|apple-touch-icon|mask-icon>`, inline/linked header SVG,
  `og:image`, `og:site_name`, `<meta name=theme-color>` (light and dark media variants),
  `manifest.json` (`theme_color`, `background_color`, icons), JSON-LD `Organization`
  (`logo`, `sameAs` = social profiles, `slogan`), footer social links.
- **Technique:** Pull from DOM and head. Keep the logo as SVG where possible. Detect
  light/dark variants (`<picture>` with `prefers-color-scheme`, or two logos swapped
  by class). Record the logo's dominant colors and clear-space guess from its header
  padding.
- **Output:** `## Brand Assets & Channels`: logo variants and where each is used,
  favicon/theme color, social profiles, slogan.

### 5.2 Colors
- **Signals:** Computed `color`, `background-color`, `border-color`, `fill`, `stroke`,
  `outline-color`, `box-shadow` colors on visible elements; CSS variables on `:root` and
  `[data-theme]` / `.dark`; `prefers-color-scheme` media blocks.
- **Technique:** Walk visible elements and **weight each color by painted area** and
  role (text vs. surface vs. border vs. CTA background). Cluster near-duplicates in
  OKLCH with ΔE < ~2. Assign a role from usage, not from hue: the most-used text color
  is `on-surface`, the CTA background is `primary`. Map back to the CSS variable name
  when one resolves to the same value (that becomes **declared**).
- **Output:** Role-named tokens (spec names: `primary`, `surface`, `on-surface`, …) plus
  Refero-style role sentences; a light/dark pair table if both themes exist.

### 5.3 Typography
- **Signals:** Computed `font-family/size/weight/line-height/letter-spacing/
  text-transform/font-feature-settings/font-variation-settings` for h1–h6, p, a,
  button, label, input, small, code, nav items; `document.fonts` (actually loaded
  faces); `@font-face` src hosts (fonts.googleapis.com, use.typekit.net, self-hosted).
- **Technique:** Group by (family, size, weight, line height) and count occurrences.
  Fit sizes to a modular scale (try ratios 1.125/1.2/1.25/1.333/1.5 from the body size
  and keep the best fit). Record tracking per size, since many brands tighten at
  display sizes. Note the font's licensing source so the agent knows whether it can
  load it, and suggest a free fallback when the face is commercial (Refero does this).
- **Output:** Spec typography tokens (`headline-display`, `body-md`, …), scale ratio,
  font roles, fallbacks, feature settings.

### 5.4 Spacing, layout, grid
- **Signals:** Computed padding/margin/gap on sections, cards, buttons and inputs;
  container `max-width`; `display:grid` templates; distance between consecutive
  sections.
- **Technique:** Histogram all spacing values and find the base unit (the GCD of the
  common values, usually 4 or 8). Report section gap, card padding, element gap,
  container width and column count. Classify density (compact / comfortable /
  spacious) from the values, not from the screenshot.
- **Output:** `spacing` tokens + Refero-style purpose table in `## Layout`.

### 5.5 Shape and elevation
- **Signals:** `border-radius` per element type; `box-shadow` strings; border widths;
  `backdrop-filter` (glass); z-index layers for nav, dropdowns and modals.
- **Technique:** Radius by element role (buttons, inputs, cards, tags, avatars). Group
  shadows into levels by blur radius. If there are no shadows, say the system is flat
  and name what replaces elevation (borders, surface tints).
- **Output:** `rounded` tokens, elevation levels with exact shadow strings.

### 5.6 Components and states
- **Signals:** Semantic selectors: `button`, `[role=button]`, `a[class*=btn]`, `input`,
  `select`, `textarea`, `[role=tab]`, `nav`, `header`, `footer`, `table`, `dialog`,
  cards (repeated siblings with background + radius + padding), badges, avatars,
  accordions (`details`, `[aria-expanded]`), toasts.
- **Technique:**
  1. Inventory components and cluster variants by computed style (primary, secondary,
     ghost, destructive…).
  2. **States:** Firecrawl actions can't hover, so read state rules from the CSSOM
     instead. Iterate `document.styleSheets` and collect rules whose selector contains
     `:hover`, `:focus-visible`, `:active`, `:disabled` or `[aria-*]` and that match a
     component. Fall back to the static HTML parse for cross-origin sheets the CSSOM
     blocks.
  3. Record component sizes: height, padding, icon size and gap.
- **Output:** Spec `components` tokens + a state table per component.

### 5.7 Tokens and variables (design system as code)
- **Signals:** All `--*` custom properties on `:root`, theme scopes and component
  scopes; Tailwind fingerprints (class shapes, `--tw-*` vars); framework fingerprints
  (shadcn `--radius`, `--primary` HSL triplets; Radix `--gray-1..12`; MUI `Mui*`
  classes; Chakra `--chakra-*`; Bootstrap `--bs-*`; Material `--md-sys-*`); public
  design-system docs or Storybook links.
- **Technique:** Resolve each variable to its computed value and build an
  alias graph (`--btn-bg → --color-primary → #ff5900`) so primitive and semantic tiers
  are both kept. Detect the UI kit, because an agent building with shadcn should be told
  "this is shadcn with these overrides".
- **Output:** Declared token names in the YAML front matter; a "Stack" line in Overview
  (e.g. "Tailwind v4 + Radix primitives").

### 5.8 Copy style and voice
- **Signals:** Markdown of 4–6 pages; specifically H1/H2s, CTAs, nav labels, form
  labels, error/empty states (signup/login pages), pricing tiers, footer legal.
- **Technique:** Code computes the facts: casing (Title vs. sentence case per element
  type), average sentence length, reading grade, use of "you/we", emoji, exclamation
  marks, Oxford comma, number/currency formats. The model then summarises tone with
  **quoted real examples** and a short preferred/avoided word list.
- **Output:** `## Content Style`: voice adjectives with evidence, casing rules per
  element, CTA verb patterns, 3–5 real example lines, words to use/avoid.

### 5.9 Motion style and animation framework
- **Framework fingerprints** (check in-page with `executeJavascript`):

  | Library | Signal |
  | --- | --- |
  | GSAP | `window.gsap`, `window.ScrollTrigger`, `gsap.version`; `.pin-spacer` elements |
  | Motion / Framer Motion | `data-framer-*` / `style` transforms set inline on React nodes; bundle string `framer-motion` or `motion/react` in script URLs |
  | Framer (site builder) | `data-framer-name`, `data-framer-component-type`, `framerusercontent.com` assets |
  | Webflow Interactions | `data-w-id`, `html[data-wf-page]`, `webflow.js` |
  | Lenis / Locomotive (smooth scroll) | `html.lenis`, `html.lenis-smooth`; `[data-scroll]`, `.has-scroll-smooth` |
  | AOS | `[data-aos]`, `window.AOS` |
  | Lottie | `lottie-player`, `dotlottie-player`, `window.lottie`, `.json` animation requests |
  | Rive | `canvas` + `@rive-app` script, `.riv` requests |
  | Three.js / WebGL | `window.THREE`, `canvas` with a `webgl` context |
  | Spline | `spline-viewer`, `prod.spline.design` |
  | Barba / page transitions | `[data-barba]`, `window.barba` |
  | View Transitions API | `::view-transition` rules, `@view-transition` in CSS |
  | Scroll-driven CSS | `animation-timeline: scroll()/view()` in CSS |
  | Pure CSS | `@keyframes` + `transition` only, none of the above |

- **Motion values:** collect `transition-duration`, `transition-timing-function`,
  `animation-*` and every `@keyframes` from the CSSOM. Cluster durations into tokens
  (fast / base / slow) and easing into named curves (`cubic-bezier(0.16,1,0.3,1)` =
  "expo-out"). Note which properties animate. Transform/opacity only is a good sign.
- **Behaviour:** use `document.getAnimations()` after load for running animations, and
  check for a `@media (prefers-reduced-motion)` block. For scroll effects, take two
  screenshots at different scroll positions (a `scroll` action exists) and let the
  model describe the change: reveal, parallax, pin, marquee.
- **Output:** `## Motion`: framework, duration and easing tokens, entrance pattern,
  hover pattern, scroll behaviour, reduced-motion policy, and "don't" rules (e.g. "no
  bounce easing").

### 5.10 Responsive behaviour
- **Signals:** All `@media` / `@container` conditions in the CSSOM (they give the real
  breakpoints); `clamp()` / `vw` in font sizes (fluid type); capture at 390, 768 and
  1440 wide.
- **Technique:** Breakpoints = the most-used `min-width`/`max-width` values. Compare the
  390px and 1440px captures: nav pattern (hamburger/drawer/bottom bar), grid column
  changes, type scale change and which sections hide. designmd.me only shows phone sizes
  "where measured". Do the same: never invent mobile values.
- **Output:** `## Responsive`: breakpoint tokens, fluid-type formula, per-component
  changes, mobile nav pattern.

### 5.11 Accessibility
- **Technique (all code, no model):**
  - Contrast for every measured text/background pair (WCAG 2.2 AA 4.5:1 / 3:1 large;
    APCA Lc as a second opinion). Flag brand pairs that fail, so the agent keeps the
    brand color but doesn't use it for small text.
  - Focus: is there a `:focus-visible` rule, and what does it look like (outline
    color/width/offset)? A site with `outline: none` and nothing replacing it is a
    "don't copy this" finding.
  - Target size: interactive elements under 24×24 CSS px (WCAG 2.5.8).
  - Structure: landmarks, one `h1`, heading order, `lang`, alt-text coverage, labelled
    inputs, `prefers-reduced-motion` support.
  - Optionally inject `axe-core` through `executeJavascript` and keep the rule IDs and
    counts.
- **Output:** `## Accessibility`: contrast-safe pairs table, focus style token, minimum
  target size, motion policy. Fix the brand's own failures rather than copying them, and
  note the fix as a deviation from the source site.

### 5.12 Imagery and iconography
- **Signals:** `<img>`/`<picture>`/CSS backgrounds (count, aspect ratios, radius,
  object-fit, overlays, filters); inline `<svg>` icons (stroke vs. fill, stroke width,
  viewBox size); icon-library fingerprints (`lucide-*`, `heroicons`, `ph-` Phosphor,
  `material-symbols`, Font Awesome `fa-`, Tabler `tabler-icon`).
- **Technique:** Code reports the icon set and stroke width. The model classifies photos
  vs. illustration vs. 3D vs. UI screenshots, lighting, color grading, subject matter
  and composition from the screenshot plus a few image crops.
- **Output:** `## Imagery & Icons` (exists) + `## Iconography` detail: set, size, stroke,
  color rule.

### 5.13 Brand, marketing and social guidelines
- **Signals:** Discover `/brand`, `/brand-guidelines`, `/press`, `/media`, `/media-kit`,
  `/newsroom`, `brand.<domain>`, and PDF links containing "brand" or "guidelines"
  (Firecrawl `map` finds them cheaply). `og:image` / `twitter:image` across pages show
  the social-card template. JSON-LD `sameAs` lists the social profiles.
- **Technique:** If a brand page exists, it is **declared** evidence that outranks
  everything else. Scrape it, including any PDF. If not, describe the OG-card template
  (layout, logo position, type, background) as an **inferred** marketing pattern.
  Don't scrape the social networks themselves: they need logins, and their terms
  forbid it.
- **Output:** `## Brand Assets & Channels`: logo usage, clear space and misuse (only if
  declared), social/OG card template, channels. Mark anything inferred.

---

## 6. Crawl plan

| What | Why |
| --- | --- |
| **Pages:** home, pricing, one product/feature page, one blog/article, docs (if any), signup or login, brand/press (if found) | Covers marketing, data-dense, long-form, form and error components, plus declared guidelines. Use Firecrawl `map` (cheap) to pick them by URL pattern |
| **Viewports:** 1440×900 (have), 390×844, optionally 768 | Real responsive evidence |
| **Themes:** light, plus dark if a `prefers-color-scheme: dark` block or theme toggle exists (`emulateMedia` isn't available in Firecrawl; set the toggle's class/attribute with `executeJavascript`) | Dark tokens |
| **Scroll:** 0 and ~1.5 viewports down | Scroll-motion evidence, sticky header state |
| **Budget** | One rich capture (home, desktop) + one mobile capture + 3–4 light captures (`html` + JS measurement, no screenshot). Merge per-page measurements by frequency |

---

## 7. Proposed DESIGN.md structure

Spec sections first, in spec order, then extensions. Verified with the installed
linter: extra `##` sections produce no warnings wherever they sit.

```
---  YAML tokens: colors, typography, rounded, spacing, components (+ motion/breakpoints as unknown-but-preserved groups)
## Overview              metaphor line, mood, audience, stack (UI kit, framework)
## Colors                role-named tokens + role sentences, light/dark table
## Typography            scale + ratio, roles, fallbacks, tracking by size, features
## Layout                base unit, purpose table, container, grid
## Elevation & Depth     levels with exact shadows, or the flat-system rule
## Shapes                radius per element
## Components            variants + state tables
## Do's and Don'ts       each rule names a token
## Motion                framework, duration/easing tokens, patterns, reduced motion
## Responsive            breakpoints, fluid type, per-component changes
## Accessibility         safe contrast pairs, focus token, target size, deviations
## Content Style         (exists) voice with quoted examples, casing, CTA verbs
## Imagery & Icons       (exists) photo/illustration treatment, icon set + stroke
## Brand Assets & Channels  logos, OG/social template, channels (declared vs inferred)
```

Keep the evidence tier visible: a short "Source: measured on 6 pages" note per section
is enough. Don't add per-line badges, which add noise for agents.

---

## 8. Recommended changes for this repo, in order

| # | Change | Value | Effort | Where |
| --- | --- | --- | --- | --- |
| 1 | **In-browser measurement script** via Firecrawl `executeJavascript` in the rich capture. It returns computed styles by element role, CSS variable alias graph, CSSOM state rules, `@media` breakpoints, transitions/keyframes, library fingerprints and contrast pairs as one JSON object (cap the size, e.g. 200 KB). Keep the static parse as the fallback when the action fails | Very high: numbers become measured, and motion/responsive/a11y become possible | Medium | `src/lib/ai/firecrawl.ts` (actions), new `src/lib/generator/measure-page.ts` (script + types), `phase-payload.ts` |
| 2 | **Deterministic post-processing in code**: color clustering + role assignment, type-scale ratio fit, spacing base unit, shadow levels, duration/easing tokens, WCAG contrast | High: removes model guessing; testable with `*.test.ts` | Medium | `src/lib/generator/` (`color-utils.ts` exists) |
| 3 | **Author prompt + schema**: add Motion, Responsive, Accessibility and Brand Assets sections; feed measured facts with tier labels; require Do's/Don'ts to name a token | High | Low–medium | `gemini.ts` schemas, `generate-design-md.ts` |
| 4 | **Mobile capture** (390 px, light formats) | Medium–high | Low | `firecrawl.ts` |
| 5 | **Multi-page crawl** via `map` + 3–4 light scrapes, merged by frequency | High for completeness, but adds latency against the 290s watchdog | Medium | scrape-and-extract worker; maybe a 4th worker so it stays inside time limits |
| 6 | **Brand/press page discovery** + PDF parse | Medium (big when it hits) | Low | same `map` call |
| 7 | **Coverage score** shown with each bundle (% measured/declared, sections present) | Medium: trust + library sort signal | Low | `coverage.ts` exists, extend it |
| 8 | **Judge loop** (see `jev-design-md-quality-loop.md`): check the DESIGN.md against the measurements and screenshot | Medium | Medium | separate doc |

Items 1–4 alone would put the output ahead of designmd.me and Refero on motion,
responsive and accessibility, which neither covers in depth.

---

## 9. Limits and things to avoid

- **Cross-origin stylesheets** block CSSOM reads (`cssRules` throws). Computed styles
  still work. For state rules, refetch those sheets in the static path.
- **Hover/focus can't be triggered** through Firecrawl actions (it has click, but no
  hover). Read state rules from CSS instead of simulating them.
- **Canvas/WebGL sites** (Three.js, Spline, Rive) yield little CSS. Say so, and describe
  motion from screenshots.
- **Bot protection and consent walls** already cause retries in `firecrawl.ts`. More
  pages means more of these, so keep per-page failures non-fatal.
- **Don't copy accessibility failures** into rules. Mark them as deviations instead.
- **Brand guidelines on a site are copyrighted.** Summarise rules and tokens. Don't
  reproduce the brand book text or redistribute logo files beyond what the bundle
  already shows.
- **Untrusted content**: page text and brand PDFs go into the model as data. Keep them
  in clearly named fields, apart from instructions (same rule as the Jev doc).
- **Time budget:** scrape-and-extract is pinned at 300s with a 290s watchdog. Measure
  the JS action's cost on slow sites before adding pages, and split into another worker
  rather than raising timeouts.
