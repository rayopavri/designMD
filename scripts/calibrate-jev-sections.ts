/**
 * Calibrates the Jev questions for the optional, measurement-backed sections
 * (Motion, Responsive, Accessibility, Brand Assets & Channels).
 *
 * Published bundles predate these sections, so calibrate-jev.ts cannot test
 * them. This scores hand-written strong and weak versions of each section for
 * two brands and prints, per question, the mean answer on strong vs weak text.
 * A useful question answers high on strong and low on weak.
 *
 *   TYPESAFE_API_KEY=… pnpm tsx scripts/calibrate-jev-sections.ts
 */
import { createJevClient, jevCostUsd } from '@/lib/quality/jev-client';
import { evaluateDesignMd } from '@/lib/quality/evaluate-design-md';

const OPTIONAL = new Set(['motion', 'responsive', 'accessibility', 'brandAssets']);

const strong = [
  `## Motion

- Durations: \`motion.fast\` 150ms for hover and press, \`motion.base\` 250ms for menus and accordions.
- Easing: \`cubic-bezier(0.2, 0, 0, 1)\` (ease-out) for everything that enters; nothing overshoots.
- Only transform and opacity animate, so motion never shifts layout.
- The site respects prefers-reduced-motion: under it, transitions drop to 0ms and the hero video is paused.

## Responsive

| Breakpoint | Width | What changes |
| --- | --- | --- |
| sm | 640px | Navigation collapses into a menu button; cards stack in one column |
| md | 768px | Two-column feature grid; section padding drops from \`{spacing.3xl}\` to \`{spacing.2xl}\` |
| lg | 1024px | Three-column grid and the full top navigation |

Headings scale with the viewport between 32px and 56px (clamp).

## Accessibility

- Body text \`{colors.on-surface}\` on \`{colors.surface}\` is 15.8:1 and passes AA.
- Deviation: the source site sets captions in #8A8F98 on #FFFFFF (3.3:1, fails AA). Use #6E737B (4.6:1) for small text.
- Focus is shown with a 2px \`{colors.primary}\` ring offset by 2px on every interactive element.
- Touch targets: 4 of 61 are below 24px; make icon buttons at least 40px.

## Brand Assets & Channels

- theme-color is #1B4DFF, the same as \`{colors.primary}\`; mobile browsers tint their toolbar with it.
- A web app manifest is present.
- Share image: a 1200×630 product screenshot on the brand blue.
- Official channels: x.com, linkedin.com, github.com.
`,
  `## Motion

- \`motion.fast\` (120ms) for buttons and toggles; \`motion.slow\` (400ms) for the page-load fade.
- Easing curves: ease-out \`cubic-bezier(0.16, 1, 0.3, 1)\` for entrances, linear for progress bars.
- Deviation: the site animates without prefers-reduced-motion rules. Wrap every transition in a reduced-motion check.

## Responsive

- 600px: the product grid goes from 4 to 2 columns and filters move into a drawer.
- 1200px: content stops growing at a 1200px max width; side margins grow instead.

## Accessibility

- Contrast: all text pairs measured pass AA except the sale badge, #FF6B6B on #FFFFFF at 2.8:1. Deviation: use #D93636 (4.6:1).
- No :focus-visible styles on the site. Deviation: add a 2px \`{colors.on-surface}\` outline on focus.
- Every page has one h1 and main, nav and footer landmarks.

## Brand Assets & Channels

- Browser theme colour #0A0A0A (\`{colors.background}\`).
- Social accounts: instagram.com, tiktok.com, youtube.com.
`,
];

const weak = [
  `## Motion

Animations are smooth and subtle, giving the interface a polished feel.

## Responsive

The layout adapts nicely to all screen sizes, from phones to large desktops.

## Accessibility

The site cares about accessibility and is easy to use for everyone. Some colours have low contrast.

## Brand Assets & Channels

The brand has a strong presence online.
`,
  `## Motion

Motion is used throughout to delight users and guide attention.

## Responsive

Mobile first. Things stack on small screens.

## Accessibility

Captions use #8A8F98 on #FFFFFF like the source site. Keep the brand's grey for small text to stay faithful.

## Brand Assets & Channels

Use the brand's assets consistently across channels.
`,
];

async function main() {
  const apiKey = process.env.TYPESAFE_API_KEY;
  if (!apiKey) throw new Error('Set TYPESAFE_API_KEY');
  const client = createJevClient({ apiKey });
  const rate: Record<string, { strong: number[]; weak: number[] }> = {};
  const quality: Record<string, { strong: number[]; weak: number[] }> = {};
  let tokens = 0;

  const docs = [
    ...strong.map((body) => ({ kind: 'strong' as const, body })),
    ...weak.map((body) => ({ kind: 'weak' as const, body })),
  ];
  const reports = await Promise.all(docs.map((d) => evaluateDesignMd(`---\nname: Acme\n---\n\n${d.body}`, client)));
  reports.forEach((rep, i) => {
    tokens += rep.inputTokens;
    for (const s of rep.sections) {
      if (!OPTIONAL.has(s.key)) continue;
      (quality[s.key] ??= { strong: [], weak: [] })[docs[i].kind].push(s.quality);
      for (const c of s.checks) (rate[`${s.key}:${c.id}`] ??= { strong: [], weak: [] })[docs[i].kind].push(c.noul);
    }
  });

  const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
  console.log('check                              strong   weak   gap');
  for (const [k, v] of Object.entries(rate).sort()) {
    const gap = mean(v.strong) - mean(v.weak);
    console.log(`${k.padEnd(34)} ${mean(v.strong).toFixed(2).padStart(6)} ${mean(v.weak).toFixed(2).padStart(6)} ${gap.toFixed(2).padStart(5)}${gap < 0.4 ? '  <- weak signal' : ''}`);
  }
  console.log('\nsection quality                    strong   weak');
  for (const [k, v] of Object.entries(quality).sort()) {
    console.log(`${k.padEnd(34)} ${mean(v.strong).toFixed(2).padStart(6)} ${mean(v.weak).toFixed(2).padStart(6)}`);
  }
  console.log(`\ninput tokens ${tokens}, about ${jevCostUsd(tokens).toFixed(4)} USD`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
