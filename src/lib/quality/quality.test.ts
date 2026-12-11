import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { colorName } from './color-names';
import { parseDesignMd } from './design-md-parts';
import { buildBatteries } from './design-md-questions';
import {
  deterministicFindings,
  evaluateDesignMd,
  overallScore,
  sectionQuality,
  verdictFor,
  type QualityReport,
} from './evaluate-design-md';
import { createJevClient, type JevClient, type JevRequest, type JevResponse } from './jev-client';
import { applyRepair, parseRepairOutput, planRepair, SPECIFICITY_FIX } from './repair-design-md';
import { refineDesignMd } from './refine-loop';
import { applyTokenChanges, colorCandidates, decideChanges, prepareScreenshot, radiusPx } from './verify-tokens';

const DOC = `---
name: Acme
colors:
  primary: "#1B4DFF"
  surface: "#FFFFFF"
  on-primary: "#FFFFFF"
rounded:
  sm: 4px
  full: 9999px
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    rounded: "{rounded.full}"
---

## Overview

Designers at small agencies use Acme to plan launches.

## Colors

Primary (#1B4DFF): CTAs and active states.

## Typography

Inter throughout.

## Layout

12-column grid.

## Elevation & Depth

Flat.

## Shapes

Small radii.

## Components

### Button Primary
Blue pill. Use for the main action.

### Card
White box.

## Do's and Don'ts

| Do | Don't |
| --- | --- |
| Use \`{colors.primary}\` for the main CTA | Don't use \`{colors.primary}\` for body text |
| Keep it clean | Don't make it messy |
| ⚠️ WCAG: button-primary fails | Verify this colour combination with a contrast checker before shipping |

## Content Style

No distinct voice patterns observed — match the brand tone described in Overview.
`;

/** A fake Jev that answers every Noul with `noul` and every Score with `score`. */
function fakeJev(noul: (id: string, req: JevRequest) => number, score = 2): JevClient & { calls: JevRequest[] } {
  const calls: JevRequest[] = [];
  return {
    model: 'jev-test',
    calls,
    async systemOne(req: JevRequest): Promise<JevResponse> {
      calls.push(req);
      const answers: JevResponse['answers'] = {};
      for (const [id, q] of Object.entries(req.questions)) {
        answers[id] =
          q.type === 'score'
            ? { type: 'score', score, confidence: 1, probabilities: {} }
            : q.type === 'noul'
              ? { type: 'noul', noul: noul(id, req) }
              : { type: 'choice', choice: Object.keys(q.criteria)[0], confidence: 1, probabilities: {} };
      }
      return { model: 'jev-test', answers, usage: { input_tokens: 100, output_tokens: 1 } };
    },
  };
}

describe('colorName', () => {
  it('names hex values in plain words', () => {
    assert.equal(colorName('#000000'), 'black');
    assert.equal(colorName('#FFFFFF'), 'white');
    assert.equal(colorName('#1B4DFF'), 'vivid blue');
    assert.equal(colorName('#004364'), 'very dark cyan');
    assert.match(colorName('#777777'), /grey/);
  });
});

describe('parseDesignMd', () => {
  it('finds tokens, sections, components and table rows', () => {
    const p = parseDesignMd(DOC);
    assert.equal((p.tokens.colors as Record<string, string>).primary, '#1B4DFF');
    assert.deepEqual(
      p.sections.map((s) => s.key),
      ['overview', 'colors', 'typography', 'layout', 'elevation', 'shapes', 'components', 'dosDonts', 'contentStyle'],
    );
    assert.deepEqual(p.components.map((c) => c.name), ['Button Primary', 'Card']);
    assert.equal(p.dosDontsRows.length, 3);
    assert.equal(p.dosDontsRows[2].generated, true);
  });

  it('sends one battery per section with checks, skipping placeholder sections', () => {
    const batteries = buildBatteries(parseDesignMd(DOC));
    assert.ok(!batteries.some((b) => b.key === 'contentStyle'));
    const comps = batteries.find((b) => b.key === 'components');
    assert.ok(comps && comps.checks.length === 6);
    assert.equal(comps?.specificityField, 'components');
    // Generated (WCAG) rows are never judged.
    const rows = batteries.find((b) => b.key === 'dosDonts');
    assert.equal(rows?.checks.length, 2);
  });
});

describe('optional measured sections', () => {
  const withOptional = `${DOC}
## Motion

- Durations: fast 150ms, base 250ms.

## Responsive

| Breakpoint | Width | What changes |
| --- | --- | --- |
| md | 768px | Two columns |

## Accessibility

- Deviation: #8A8F98 on #FFFFFF is 3.3:1; use #6E737B.

## Brand Assets & Channels

- Theme colour #1B4DFF.
`;

  it('parses the four optional sections', () => {
    const keys = parseDesignMd(withOptional).sections.map((s) => s.key);
    for (const k of ['motion', 'responsive', 'accessibility', 'brandAssets'] as const) assert.ok(keys.includes(k), k);
  });

  it('asks Jev about each optional section and moves the small-screen check out of Layout', () => {
    const batteries = buildBatteries(parseDesignMd(withOptional));
    const ids = (key: string) => batteries.find((b) => b.key === key)?.checks.map((c) => c.id) ?? [];
    assert.deepEqual(ids('motion'), ['durations', 'easing', 'reduced_motion']);
    assert.deepEqual(ids('responsive'), ['breakpoints', 'what_changes']);
    assert.deepEqual(ids('accessibility'), ['contrast', 'fix_not_copy', 'focus']);
    assert.deepEqual(ids('brandAssets'), ['names_assets']);
    assert.ok(!ids('layout').includes('responsive'));
    // Without a Responsive section, Layout still asks about small screens.
    const plain = buildBatteries(parseDesignMd(DOC)).find((b) => b.key === 'layout');
    assert.ok(plain?.checks.some((c) => c.id === 'responsive'));
  });

  it('never marks optional sections as missing', async () => {
    const report = await evaluateDesignMd(DOC, fakeJev(() => 0.9));
    assert.ok(!report.sections.some((s) => ['motion', 'responsive', 'accessibility', 'brandAssets'].includes(s.key)));
  });
});

describe('scoring', () => {
  it('maps probabilities to verdicts with the 0.7 / 0.3 bands', () => {
    assert.equal(verdictFor(0.71), 'pass');
    assert.equal(verdictFor(0.5), 'unsure');
    assert.equal(verdictFor(0.3), 'fail');
  });

  it('weights checks and specificity', () => {
    const q = sectionQuality(
      [
        { id: 'a', noul: 0.9, verdict: 'pass', weight: 1, fix: '' },
        { id: 'b', noul: 0.1, verdict: 'fail', weight: 1, fix: '' },
      ],
      3,
    );
    assert.equal(q, 0.65); // 0.7 * 0.5 + 0.3 * 1
    assert.equal(overallScore([{ key: 'colors', quality: 1, specificity: 3, checks: [] }]), 100);
    assert.equal(overallScore([{ key: 'colors', quality: 1, specificity: 3, checks: [] }], 2), 96);
  });

  it('flags short tables and untokened rows in code', () => {
    const fixes = deterministicFindings(parseDesignMd(DOC)).map((f) => f.fix);
    assert.ok(fixes.some((f) => /has 2 rows/.test(f)));
    assert.ok(fixes.some((f) => /Keep it clean/.test(f)));
  });

  it('scores a document, marking missing required sections as zero', async () => {
    const jev = fakeJev(() => 0.9, 3);
    const report = await evaluateDesignMd(DOC.replace(/## Shapes[\s\S]*?(?=## Components)/, ''), jev);
    const shapes = report.sections.find((s) => s.key === 'shapes');
    assert.equal(shapes?.missing, true);
    assert.equal(shapes?.quality, 0);
    assert.ok(report.score > 50 && report.score < 100);
    assert.equal(report.inputTokens, 100 * jev.calls.length);
  });
});

describe('repair', () => {
  it('rewrites only planned sections and keeps generated table rows', async () => {
    const report = await evaluateDesignMd(DOC, fakeJev((id) => (id.endsWith('_actionable') ? 0.1 : 0.9)));
    const plan = planRepair(DOC, report);
    assert.ok(plan.sections.some((s) => s.key === 'dosDonts'));
    const output = [
      "## Do's and Don'ts",
      '',
      '| Do | Don\'t |',
      '| --- | --- |',
      '| Fill the main CTA with `{colors.primary}` | Don\'t fill cards with `{colors.primary}` |',
    ].join('\n');
    const next = applyRepair(DOC, { sections: plan.sections.filter((s) => s.key === 'dosDonts') }, parseRepairOutput(output));
    assert.match(next, /Fill the main CTA/);
    assert.match(next, /⚠️ WCAG: button-primary fails/);
    assert.doesNotMatch(next, /Keep it clean/);
    assert.match(next, /## Overview\n\nDesigners at small agencies/);
    assert.match(next, /^---\nname: Acme/);
  });

  it('plans a failed check in a strong section and a weak section with no failed checks', () => {
    const check = (id: string, verdict: 'pass' | 'fail' | 'unsure') => ({ id, noul: 0.5, verdict, weight: 1, fix: `fix ${id}` });
    const report = {
      score: 88,
      model: 'm',
      inputTokens: 0,
      codeFindings: [],
      sections: [
        { key: 'components' as const, quality: 0.82, specificity: 3, checks: [check('card_states', 'fail')] },
        { key: 'overview' as const, quality: 0.75, specificity: 1, checks: [check('names_audience', 'unsure')] },
        { key: 'colors' as const, quality: 0.98, specificity: 3, checks: [check('explains_strategy', 'unsure')] },
      ],
    };
    const plan = planRepair(DOC, report);
    assert.deepEqual(plan.sections.map((s) => s.key), ['overview', 'components']);
    assert.deepEqual(plan.sections[0]!.fixes, ['fix names_audience', SPECIFICITY_FIX]);
    assert.deepEqual(plan.sections[1]!.fixes, ['fix card_states']);
  });

  it('ignores output for sections that were not planned', () => {
    const plan = { sections: [{ key: 'layout' as const, heading: 'Layout', text: '', fixes: [] }] };
    const next = applyRepair(DOC, plan, parseRepairOutput('## Overview\n\nSomething invented.\n\n## Layout\n\n12-column grid, 24px gutters.'));
    assert.match(next, /24px gutters/);
    assert.doesNotMatch(next, /Something invented/);
  });
});

describe('refine loop', () => {
  const report = (score: number): QualityReport => ({
    score,
    model: 'm',
    inputTokens: 0,
    codeFindings: [],
    sections: [{ key: 'layout', quality: 0.2, specificity: 0, checks: [{ id: 'grid', noul: 0.1, verdict: 'fail', weight: 1, fix: 'add grid' }] }],
  });
  const md = '---\na: 1\n---\n\n## Layout\n\nGrid.\n';

  it('keeps improvements and stops at the target', async () => {
    const scores: Record<string, number> = { [md]: 60 };
    let n = 0;
    const res = await refineDesignMd(
      md,
      {
        evaluate: async (d) => report(scores[d] ?? 0),
        lintErrors: async () => 0,
        repair: async () => {
          n += 1;
          const d = `${md}v${n}`;
          scores[d] = n === 1 ? 80 : 95;
          return d;
        },
      },
      { deadlineMs: Date.now() + 60_000, roundBudgetMs: 1 },
    );
    assert.equal(res.report.score, 95);
    assert.equal(res.rounds.length, 2);
    assert.equal(res.stoppedBecause, 'target reached');
    assert.equal(res.changed, true);
  });

  it('never keeps a worse or lint-breaking rewrite', async () => {
    const res = await refineDesignMd(
      md,
      {
        evaluate: async (d) => report(d === md ? 60 : 59),
        lintErrors: async () => 0,
        repair: async () => `${md}worse`,
      },
      { deadlineMs: Date.now() + 60_000, roundBudgetMs: 1 },
    );
    assert.equal(res.md, md);
    assert.equal(res.stoppedBecause, 'no gain');

    const broken = await refineDesignMd(
      md,
      {
        evaluate: async () => report(60),
        lintErrors: async (d) => (d === md ? 0 : 1),
        repair: async () => `${md}broken`,
      },
      { deadlineMs: Date.now() + 60_000, roundBudgetMs: 1 },
    );
    assert.equal(broken.md, md);
    assert.match(broken.stoppedBecause, /lint error/);
  });

  it('starts no round it cannot finish', async () => {
    const res = await refineDesignMd(
      md,
      { evaluate: async () => report(60), lintErrors: async () => 0, repair: async () => assert.fail('should not run') },
      { deadlineMs: Date.now() + 1_000, roundBudgetMs: 5_000 },
    );
    assert.equal(res.stoppedBecause, 'out of time');
  });
});

describe('screenshot token check', () => {
  const brand = {
    colors: [
      { name: 'primary', hex: '#004364', rationale: '' },
      { name: 'on-primary', hex: '#FFFFFF', rationale: '' },
      { name: 'accent', hex: '#635BFF', rationale: '' },
      { name: 'on-surface', hex: '#FFFFFF', rationale: '' },
    ],
    designStyles: [] as string[],
    components: [{ name: 'button-primary', rounded: '{rounded.full}' }],
    rounded: [
      { name: 'sm', value: '4px' },
      { name: 'full', value: '9999px' },
    ],
  };
  const candidates = colorCandidates(brand);
  const choice = (c: string, p = 0.9) => ({ type: 'choice', choice: c, probabilities: { [c]: p } });
  const key = (hex: string) => candidates.find((c) => c.hex === hex)!.key;

  it('moves primary to the CTA colour when both orderings agree', () => {
    const changes = decideChanges(brand, candidates, {
      has_solid_button: { noul: 0.95 },
      cta_color: choice(key('#635BFF')),
      cta_color_rev: choice(key('#635BFF')),
      theme: choice('light'),
      theme_rev: choice('light'),
      button_corners: choice('slightly_rounded'),
      button_corners_rev: choice('slightly_rounded'),
    });
    assert.deepEqual(
      changes.map((c) => c.kind),
      ['primary-color', 'button-radius'],
    );
    const next = applyTokenChanges(brand, changes);
    assert.equal(next.colors[0].hex, '#635BFF');
    assert.equal(next.components[0].rounded, '{rounded.sm}');
  });

  it('changes nothing when the two orderings disagree', () => {
    const changes = decideChanges(brand, candidates, {
      has_solid_button: { noul: 0.95 },
      cta_color: choice(key('#635BFF')),
      cta_color_rev: choice(key('#004364')),
      theme: choice('dark'),
      theme_rev: choice('light'),
    });
    assert.deepEqual(changes, []);
  });

  it('never makes a white button the primary unless the page is clearly light', () => {
    const changes = decideChanges(brand, candidates, {
      has_solid_button: { noul: 0.95 },
      cta_color: choice(key('#FFFFFF')),
      cta_color_rev: choice(key('#FFFFFF')),
      theme: choice('dark', 0.95),
      theme_rev: choice('dark', 0.95),
    });
    assert.deepEqual(changes, [{ kind: 'dark-mode', to: true }]);
  });

  it('reads radius values', () => {
    assert.equal(radiusPx('0.5rem'), 8);
    assert.equal(radiusPx('9999px'), 9999);
    assert.equal(radiusPx('{rounded.md}'), null);
  });

  it('prepares screenshots within Jev size limits', async () => {
    const sharp = (await import('sharp')).default;
    const wide = await sharp({ create: { width: 3000, height: 200, channels: 3, background: '#336699' } }).png().toBuffer();
    const meta = await sharp(await prepareScreenshot(wide)).metadata();
    assert.equal(meta.format, 'jpeg');
    assert.ok(meta.width! <= 1568 && meta.height! >= 280);
  });
});

describe('jev client', () => {
  it('retries rate limits, sends the images header only with images', async () => {
    const seen: Array<Record<string, string>> = [];
    let n = 0;
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      seen.push(init.headers as Record<string, string>);
      n += 1;
      if (n === 1) return new Response('slow down', { status: 429 });
      return new Response(JSON.stringify({ model: 'jev-1.14.0', answers: {}, usage: { input_tokens: 1, output_tokens: 0 } }));
    }) as typeof fetch;
    const jev = createJevClient({ apiKey: 'k', fetchImpl });
    await jev.systemOne({ state: 's', questions: {} });
    assert.equal(n, 2);
    assert.equal(seen[1]['TypeSafe-Danger-Zone-Images'], undefined);
    await jev.systemOne({ state: 'x', questions: {}, assets: { x: { type: 'image', format: 'jpg', data_base64: 'AA==' } } });
    assert.equal(seen[2]['TypeSafe-Danger-Zone-Images'], 'true');
  });

  it('throws on a bad request instead of answering', async () => {
    const jev = createJevClient({ apiKey: 'k', fetchImpl: (async () => new Response('bad', { status: 400 })) as typeof fetch });
    await assert.rejects(jev.systemOne({ state: 's', questions: {} }), /400/);
  });
});
