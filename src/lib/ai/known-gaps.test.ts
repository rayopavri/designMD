import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendKnownGaps, knownGapsLines } from './known-gaps';
import type { AuthorFacts } from '@/lib/generator/measure-analysis';

const facts = (over: Partial<AuthorFacts> = {}): AuthorFacts => ({
  copy: null,
  accessibility: {
    contrast: [], failing: 0, focusVisible: null, outlineRemoved: 0, smallTargets: null, reducedMotion: null,
    lang: null, landmarks: [], h1Count: null, headingSkips: null, altCoverage: null, labelCoverage: null,
  },
  motion: null,
  breakpoints: [],
  fluidType: false,
  typeScale: null,
  spacingBase: null,
  libraries: { uiKit: [], animation: [], icons: [], siteBuilder: [] },
  brandAssets: null,
  absent: ['Only a light theme: no prefers-color-scheme: dark rules or dark-theme class in the CSS.'],
  ...over,
});

test('lists absences, missing states, blocked CSS and font licence', () => {
  const lines = knownGapsLines(
    facts({
      coverage: { sheets: 4, blockedSheets: 3 },
      states: [{ selector: '.btn:hover', state: 'hover', changes: { color: '#fff' }, component: 'button', matches: 3 }],
      fonts: [
        { family: 'Inter', roles: ['body'], source: 'Google Fonts' },
        { family: 'Söhne', roles: ['display'], source: 'self-hosted' },
      ],
    }),
  ).join('\n');
  assert.match(lines, /Not found: Only a light theme/);
  assert.match(lines, /3 of 4 stylesheets could not be read.*absences below may be wrong/);
  assert.match(lines, /Buttons: no measured focus, disabled state/);
  assert.doesNotMatch(lines, /Inputs:/); // no input states seen at all: not every page has inputs
  assert.match(lines, /Font licence: Söhne is served from self-hosted/);
  assert.doesNotMatch(lines, /Font licence: Inter/);
  assert.match(lines, /Mobile layout was not measured/);
});

test('mobile pass and focus-visible count as covered', () => {
  const lines = knownGapsLines(
    facts({
      mobile: { viewport: 390, rows: [] },
      states: [
        { selector: '.b:hover', state: 'hover', changes: {}, component: 'button' },
        { selector: '.b:focus-visible', state: 'focus-visible', changes: {}, component: 'button' },
        { selector: '.b:disabled', state: 'disabled', changes: {}, component: 'button' },
      ],
    }),
  ).join('\n');
  assert.match(lines, /1440px and 390px wide/);
  assert.doesNotMatch(lines, /Mobile layout was not measured|Buttons:/);
});

test('without measurement it says so', () => {
  assert.match(knownGapsLines(null)[0], /without a browser measurement/);
});

test('appends once, replacing an existing section', () => {
  const md = '## Overview\n\nText.\n\n## Known Gaps\n\n- old\n\n## Imagery & Icons\n\nPhotos.\n';
  const out = appendKnownGaps(appendKnownGaps(md, facts()), facts());
  assert.equal(out.match(/## Known Gaps/g)?.length, 1);
  assert.doesNotMatch(out, /- old/);
  assert.ok(out.trimEnd().endsWith('Do not add colours, sizes, radii or shadows that are not in the YAML.'));
  assert.ok(out.indexOf('## Imagery & Icons') < out.indexOf('## Known Gaps'));
});
