---
name: UIUXskills
description: A library of DESIGN.md design skills for AI tools, where each brand's own colours and type are the loudest thing on the page.
colors:
  canvas: "#0A0A0B"
  surface: "#101012"
  surface-raised: "#15151A"
  hover-card: "#101013"
  hover-row: "#16161A"
  ink: "#F2F1EE"
  ink-on-light: "#0A0A0B"
  sub: "#8E8E94"
  muted: "#85858C"
  border: "#1F1F23"
  border-soft: "#17171A"
  primary: "#8B7BFF"
  lime: "#C5E96A"
  peach: "#E0B868"
  danger: "#E5484D"
  cyan: "#6CC9E4"
typography:
  display:
    fontFamily: "Schibsted Grotesk, system-ui, sans-serif"
    fontSize: "76px"
    fontWeight: 500
    lineHeight: 1.02
    letterSpacing: "-0.025em"
  headline:
    fontFamily: "Schibsted Grotesk, system-ui, sans-serif"
    fontSize: "54px"
    fontWeight: 500
    lineHeight: 1.02
    letterSpacing: "-0.022em"
  title:
    fontFamily: "Schibsted Grotesk, system-ui, sans-serif"
    fontSize: "28px"
    fontWeight: 500
    lineHeight: 1.08
    letterSpacing: "-0.018em"
  body:
    fontFamily: "Schibsted Grotesk, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.6
  body-small:
    fontFamily: "Schibsted Grotesk, system-ui, sans-serif"
    fontSize: "12.5px"
    fontWeight: 400
    lineHeight: 1.55
  label:
    fontFamily: "Schibsted Grotesk, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 500
    lineHeight: 1.4
  data:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.5
rounded:
  sm: "4px"
  md: "6px"
  lg: "8px"
  xl: "12px"
  full: "9999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
  xl: "32px"
  section: "64px"
  section-hero: "80px"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ink-on-light}"
    typography: "{typography.label}"
    rounded: "{rounded.full}"
    padding: "0 28px"
    height: "48px"
  button-secondary:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.sub}"
    rounded: "{rounded.full}"
    padding: "0 28px"
    height: "48px"
  button-auth:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    height: "44px"
  segmented-active:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ink-on-light}"
    rounded: "{rounded.full}"
    height: "32px"
  segmented-track:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.sub}"
    rounded: "{rounded.full}"
  card-skill:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    padding: "20px"
  panel:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.xl}"
    padding: "24px"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    height: "44px"
  tag:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.sub}"
    typography: "{typography.label}"
    rounded: "{rounded.full}"
    padding: "2px 8px"
  link:
    textColor: "{colors.primary}"
    typography: "{typography.body}"
  card-skill-hover:
    backgroundColor: "{colors.hover-card}"
  row-hover:
    backgroundColor: "{colors.hover-row}"
  meta-label:
    textColor: "{colors.muted}"
    typography: "{typography.label}"
  divider:
    backgroundColor: "{colors.border}"
    height: "1px"
  section-rule:
    backgroundColor: "{colors.border-soft}"
    height: "1px"
  status-done:
    textColor: "{colors.lime}"
    typography: "{typography.label}"
  status-warning:
    textColor: "{colors.peach}"
    typography: "{typography.label}"
  status-error:
    textColor: "{colors.danger}"
    typography: "{typography.label}"
  status-admin:
    textColor: "{colors.cyan}"
    typography: "{typography.label}"
---

# Design System: UIUXskills

## Overview

**Creative North Star: "The Specimen Drawer"**

UIUXskills is a collector's cabinet of other people's design systems. The chrome is a dark, quiet drawer: near-black surfaces, warm off-white ink, hairline borders and one sans face. Then each drawer is pulled open on a specimen (Linear's indigo, Stripe's blurple, Ramp's yellow) and that specimen is the only loud thing on the page. The interface earns its character by holding real brand colour and real type well, not by decorating itself.

The incumbent look was a stock "AI dev tool" template: tracked-caps mono kickers over every heading, two-tone white-then-gray headlines, coloured glow halos and pulsing status dots. Those are rejected, and the Don'ts below name them. Monospace is kept, but only where the content is code or data.

**Key Characteristics:**
- Dark canvas (#0A0A0B) chosen for the use scene: people compare saturated brand palettes against it and paste the files into dark editors.
- One sans family (Schibsted Grotesk) for everything a person reads; JetBrains Mono only for hex values, token names, file names, commands and timings.
- Brand palettes are content. The palette strip on every skill card and the per-brand colour in the home headline are the signature.
- Flat surfaces separated by hairlines and tone, not shadows.

## Colors

A neutral dark scale with one action accent (violet) and three status hues; brand colour comes from the content, never the chrome.

### Primary
- **Specimen Violet** (#8B7BFF): links, the focus ring, text selection, the active nav dot and in-progress spinners. Never a fill behind text: white on it is 3.3:1.

### Secondary
- **Done Lime** (#C5E96A): completed states and coverage bars only.
- **Caution Peach** (#E0B868): warnings, slow or stopped runs.
- **Error Red** (#E5484D): destructive actions and error text.
- **Admin Cyan** (#6CC9E4): admin-only states such as a pipeline re-run.

### Neutral
- **Drawer Black** (#0A0A0B): page canvas, card fill, and the text colour on light (ink) buttons.
- **Drawer Lining** (#101012) and **Raised Lining** (#15151A): panels, inputs, segmented-control tracks.
- **Warm Ink** (#F2F1EE): headings, primary text, primary button fill.
- **Label Gray** (#8E8E94): secondary text and paragraphs (6.1:1 on canvas).
- **Muted Gray** (#85858C): labels, metadata, placeholders. It clears 4.5:1 on every surface, hover rows included.
- **Hairline** (#1F1F23) and **Soft Hairline** (#17171A): borders, grid gaps, section rules.

### Named Rules
**The Specimen Rule.** Saturated colour on a page belongs to the brand being shown. Chrome stays neutral, apart from violet for action and the status hues.

**The Contrast Floor Rule.** Text tokens must clear 4.5:1 on canvas, surface, raised surface and hover row. Check a new gray against #16161A before adding it.

## Typography

**Body and display font:** Schibsted Grotesk (variable, self-hosted via next/font/local, fallback system-ui).
**Data font:** JetBrains Mono (variable, self-hosted, fallback ui-monospace).

Schibsted Grotesk is a newsroom grotesk: firm, slightly narrow, with more character than the usual UI sans. Medium (500) carries every heading; tracking tightens as size grows.

### Hierarchy
- **Display** (500, 46/62/76px responsive, line-height 1.02, -0.025em): the home headline only.
- **Headline** (500, 44–56px, 1.02, -0.022em): page h1s.
- **Title** (500, 28px, 1.08, -0.018em): section h2s on detail pages.
- **Body** (400, 14–17px, 1.6): paragraphs, kept to roughly 36–42rem.
- **Body small** (400, 12.5–13px, 1.55): card taglines, helper text.
- **Label** (500, 12px, sentence case, no tracking): field labels, group labels, metadata.
- **Data** (JetBrains Mono 400, 12px): hex values, token names, file names, commands, elapsed times.

### Named Rules
**The 12px Floor Rule.** Nothing a person needs to read is smaller than 12px.

**The Sentence Case Rule.** Labels are sentence case at normal tracking. No uppercase letter-spaced labels.

**The Mono Is Data Rule.** If the text is not code, a value or a file name, it is set in the sans.

## Layout

Content sits in a centred container (max-width 72rem; 80rem on landing grids) with 24px gutters (32px from 1024px). Sections are separated by a soft hairline and 64–80px of vertical padding. Detail pages use a 12-column grid: a 3-column heading and intro rail, and a 9-column content area. Skill grids are 1/2/3/4 columns with 1px hairline gaps drawn by the grid background. Spacing follows Tailwind's 4px base. Headings use `text-wrap: balance` and paragraphs use `text-wrap: pretty`.

## Elevation & Depth

Flat. Depth comes from tone (canvas → surface → raised surface) and hairline borders. The only shadow is a neutral one under sticky admin action bars (`0 12px 36px -12px rgba(0,0,0,0.6)`), which separates a bar that floats over scrolling content. Overlays (search sheet, auth modal) dim the page with `rgba(4,4,6,0.78)` and a 6px backdrop blur.

### Named Rules
**The No-Glow Rule.** No coloured box-shadows or halos, on any control, in any state.

## Shapes

Pills (fully rounded) for actions, segmented controls and tags; 6px for inputs and auth buttons; 8–12px for panels and code blocks; 4px or square for grid cards, whose edges are the grid's hairlines. Palette strips are 6px tall with rounded ends.

## Components

### Buttons
Quiet pills that read as type first.
- **Primary:** Warm Ink fill, Drawer Black text, 48px tall (40px in cards), 28px side padding, label weight. Hover lowers opacity to 90%.
- **Secondary:** transparent with a Hairline border and Label Gray text. Hover lowers opacity to 70%.
- **Auth:** full-width, 44px, 6px radius, Drawer Lining fill with a Hairline border.
- **Focus:** a 2px violet outline offset by 2px, on every interactive element.

### Segmented control
A Raised Lining pill track with a Hairline border. The active segment is a Warm Ink pill with Drawer Black text; inactive segments are Label Gray. Used for the file tabs, the tool picker and the preview Dark/Light toggle.

### Skill card (signature)
A Drawer Black cell in a hairline grid: a 6px palette strip of the brand's real colours, the brand name (16px, 500), a one-line tagline in Label Gray, then a category tag with the tool count and last-updated time. Hover tints the cell to #101013. There is no type label and no icon glyph.

### Panels and code blocks
Drawer Lining, a Hairline border and a 12px radius. Code blocks carry a monospace file-name title bar, line numbers and a copy action.

### Inputs
Drawer Lining fill, Hairline border, 6px radius, 44px tall, sans text. Placeholders use Muted Gray.

### Tags
Raised Lining pill, Hairline border, 12px Label Gray sans text. No leading dot.

### Progress
In-progress states use the Loader2 spinner in violet (or Label Gray when quiet). No pulsing dots.

## Do's and Don'ts

### Do:
- **Do** let the brand being shown supply the colour: palette strips, token swatches, the per-brand headline word.
- **Do** keep text at 12px or larger and labels in sentence case.
- **Do** use JetBrains Mono only for code, values, file names, commands and timings.
- **Do** separate surfaces with tone and hairlines (#1F1F23, #17171A).
- **Do** check every new gray against the darkest hover row (#16161A) for 4.5:1.
- **Do** bound any looping motion to under 5s, pause it off screen, on hover, on focus and in hidden tabs, and hold still under reduced motion.
- **Do** keep loading feedback under reduced motion without moving anything: spinners stop turning and breathe in opacity; opacity-only pulses keep running.
- **Do** let a brand name break inside the box when it is one long word; never let it push the page sideways.

### Don't:
- **Don't** put a tracked-caps or monospace kicker above a heading.
- **Don't** split a heading into a white line and a gray line.
- **Don't** add coloured glows, halos or zero-offset colour shadows.
- **Don't** use pulsing dots or decorative status lights. A status shown must be real and wired to data.
- **Don't** show invented numbers: vote counts, version strings, coverage percentages or uptime that the system did not produce.
- **Don't** put white text on Specimen Violet (3.3:1).
- **Don't** repeat a label every card shares ("Design skill"), or decorate with Unicode glyphs in place of icons.
