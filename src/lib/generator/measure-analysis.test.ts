import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { PageMeasurement } from './measure-page';
import { parseMeasurement } from './measure-page';
import {
  analyzeCopy,
  analyzeElevation,
  contrastFix,
  contrastFixes,
  fontSource,
  optionalSections,
  analyzeMeasurement,
  breakpoints,
  caseOf,
  clusterColors,
  deltaE,
  easingName,
  factsForAuthor,
  factsForExtraction,
  fitTypeScale,
  rgbToHex,
  spacingBase,
  tidyDeclarations,
} from './measure-analysis';

// Real output of MEASURE_PAGE_SCRIPT on __fixtures__/measurement-dark.html in Chromium.
const fixture = JSON.parse(
  readFileSync(path.join(__dirname, '__fixtures__', 'measurement-dark.json'), 'utf8'),
) as PageMeasurement;

test('parseMeasurement picks our JSON out of the action returns', () => {
  const m = { v: 1, ms: 5, colors: [{ hex: '#FFFFFF', bg: 1, text: 0, border: 0, cta: 0 }] };
  assert.deepEqual(parseMeasurement([{ type: 'undefined', value: undefined }, { type: 'string', value: JSON.stringify(m) }]), m);
  assert.deepEqual(parseMeasurement([{ type: 'object', value: m }]), m);
  // A failed or empty run is not evidence.
  assert.equal(parseMeasurement([{ type: 'string', value: JSON.stringify({ v: 1, errors: ['fatal: boom'] }) }]), null);
  assert.equal(parseMeasurement([{ type: 'string', value: '{bad json' }]), null);
  assert.equal(parseMeasurement([{ type: 'string', value: JSON.stringify({ v: 99 }) }]), null);
  assert.equal(parseMeasurement(undefined), null);
});

test('analyzeMeasurement assigns colour roles by usage on a real capture', () => {
  const f = analyzeMeasurement(fixture);
  const role = (r: string) => f.colors.find((c) => c.role === r)?.hex;
  assert.equal(f.theme, 'dark');
  assert.equal(role('background'), '#0B0B0F');
  assert.equal(role('surface'), '#15151B');
  assert.equal(role('primary'), '#FF5900');
  assert.equal(role('on-surface'), '#E6E6E6');
  assert.equal(role('on-surface-muted'), '#A0A0A8');
  assert.equal(role('outline'), '#2A2A33');
});

test('analyzeMeasurement reports layout, shape, motion and accessibility facts', () => {
  const f = analyzeMeasurement(fixture);
  assert.equal(f.spacing.base, 4);
  assert.equal(f.spacing.containerMaxWidth, '1200px');
  assert.equal(f.radius.button, '12px');
  assert.equal(f.radius.card, '16px');
  assert.equal(f.radius.input, '8px');
  assert.equal(f.radius.badge, '9999px');
  assert.equal(f.elevation.flat, false);
  assert.equal(f.elevation.levels[0].blur, 24);
  assert.deepEqual(f.breakpoints, [768, 1024]);
  assert.deepEqual(f.motion?.durations, { fast: '150ms', base: '200ms' });
  assert.equal(f.motion?.easings[0].name, 'expo-out');
  assert.deepEqual(f.typography.tracking, [{ size: 56, em: -0.02 }]);
  assert.equal(f.accessibility.focusVisible, true);
  assert.equal(f.accessibility.reducedMotion, true);
  assert.equal(f.accessibility.failing, 1);
  assert.deepEqual(f.states[0], {
    selector: '.btn-primary:hover',
    state: 'hover',
    changes: { 'background-color': '#FF7A33', transform: 'translateY(-1px)' },
  });
  assert.deepEqual(f.copy?.ctaVerbs, ['start', 'book', 'get']);
  assert.equal(f.copy?.headingCase, 'sentence');
  assert.equal(f.copy?.person, 'second-person (you)');
  assert.deepEqual(f.brandAssets?.socials, ['https://x.com/acme', 'https://github.com/acme']);
});

test('prompt blocks stay small', () => {
  const f = analyzeMeasurement(fixture);
  assert.ok(JSON.stringify(factsForExtraction(f)).length < 6_000);
  assert.ok(JSON.stringify(factsForAuthor(f)).length < 4_000);
  assert.equal('copy' in factsForExtraction(f), false);
});

test('analyzeMeasurement tolerates an empty measurement', () => {
  const f = analyzeMeasurement({ v: 1 });
  assert.equal(f.theme, 'light');
  assert.deepEqual(f.colors, []);
  assert.equal(f.motion, null);
  assert.equal(f.copy, null);
  assert.deepEqual(f.absent, []);
});

test('deltaE and clusterColors merge near-identical colours', () => {
  assert.ok(deltaE('#FF5900', '#FF5A01') < 2);
  assert.ok(deltaE('#FF5900', '#0066FF') > 20);
  const merged = clusterColors([
    { hex: '#111111', bg: 1000, text: 0, border: 0, cta: 0 },
    { hex: '#121212', bg: 500, text: 0, border: 0, cta: 0 },
    { hex: '#FF5900', bg: 0, text: 0, border: 0, cta: 2 },
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged.find((c) => c.hex === '#111111')?.bg, 1500);
});

test('fitTypeScale finds a ratio only when sizes follow one', () => {
  assert.equal(fitTypeScale([16, 20, 25, 31.25, 39], 16)?.name, 'Major Third');
  // Rounded to whole pixels, as real CSS usually is.
  assert.equal(fitTypeScale([16, 19, 23, 28, 33], 16)?.name, 'Minor Third');
  assert.equal(fitTypeScale([16, 21, 37, 59], 16), null);
  assert.equal(fitTypeScale([16, 20, 25], 16), null);
});

test('spacingBase picks the largest unit most values share', () => {
  assert.equal(spacingBase({ 8: 10, 16: 8, 24: 5, 32: 3, 4: 1 }), 8);
  assert.equal(spacingBase({ 4: 10, 8: 8, 12: 6, 20: 3 }), 4);
  assert.equal(spacingBase({ 5: 10, 7: 10, 13: 10 }), null);
  assert.equal(spacingBase({ 8: 2 }), null);
});

test('analyzeElevation separates depth shadows from rings and groups by blur', () => {
  const e = analyzeElevation({
    v: 1,
    shadows: [
      { value: 'rgba(0, 0, 0, 0.1) 0px 1px 2px 0px', count: 9 },
      { value: 'rgba(0, 0, 0, 0.1) 0px 1px 3px 0px, rgba(0, 0, 0, 0.06) 0px 1px 2px 0px', count: 4 },
      { value: 'rgba(0, 0, 0, 0.2) 0px 10px 30px 0px', count: 2 },
      { value: 'rgb(59, 130, 246) 0px 0px 0px 2px', count: 1 },
      { value: 'rgba(0, 0, 0, 0.1) 0px 2px 4px 0px inset', count: 1 },
    ],
  });
  assert.deepEqual(e.levels.map((l) => l.blur), [2, 30]);
  assert.equal(e.levels[0].shadow, 'rgba(0, 0, 0, 0.1) 0px 1px 2px 0px');
  assert.deepEqual(e.rings, ['rgb(59, 130, 246) 0px 0px 0px 2px']);
  assert.equal(analyzeElevation({ v: 1, shadows: [] }).flat, true);
});

test('easingName names common curves and flags overshoot', () => {
  assert.equal(easingName('cubic-bezier(0.4, 0, 0.2, 1)'), 'standard (Material / Tailwind default)');
  assert.equal(easingName('ease'), 'ease (CSS default)');
  assert.equal(easingName('cubic-bezier(0.34, 1.56, 0.64, 1)'), 'custom overshoot (bounce/back)');
  assert.equal(easingName('cubic-bezier(0.3, 0.2, 0.1, 0.9)'), 'custom curve');
});

test('breakpoints turns max-width into the next pixel and keeps the most used', () => {
  assert.deepEqual(breakpoints({ v: 1, css: { minWidths: { 640: 3, 768: 10, 1024: 8 }, maxWidths: { 767: 4, 100: 9 } } as unknown as PageMeasurement['css'] }), [640, 768, 1024]);
});

test('caseOf classifies short lines', () => {
  assert.equal(caseOf('Ship faster with Acme'), 'sentence');
  assert.equal(caseOf('Build Your Next Big Thing'), 'title');
  assert.equal(caseOf('GET STARTED'), 'upper');
  assert.equal(caseOf('get started'), 'lower');
  assert.equal(caseOf('The API for AI teams'), 'sentence');
  assert.equal(caseOf('Fast builds'), 'sentence');
  assert.equal(caseOf('Fast Builds'), 'title');
});

test('analyzeCopy reports voice facts with quotes', () => {
  const c = analyzeCopy({
    headings: [{ level: 1, text: 'Payments infrastructure for the internet' }, { level: 2, text: 'Why teams switch?' }],
    ctas: ['Start now', 'Contact sales', 'Start building'],
    nav: ['Products', 'Pricing'],
    paragraphs: ['We help you move money. Millions of businesses use our platform every day!'],
  });
  assert.equal(c?.headingCase, 'sentence');
  assert.deepEqual(c?.ctaVerbs, ['start', 'contact']);
  assert.equal(c?.person, 'both');
  assert.equal(c?.exclamations, 1);
  assert.equal(c?.questionHeadings, 1);
  assert.equal(analyzeCopy({ headings: [], ctas: [], nav: [], paragraphs: [] }), null);
});

test('analyzeCopy drops CTAs that are really nav links, skip links or cookie controls', () => {
  const c = analyzeCopy({
    headings: [{ level: 1, text: 'Plan and build products' }],
    ctas: ['Skip to content →', 'Product', 'Resources', 'Get started', 'Cookie settings', 'Accept all cookies', 'Reject all', 'Skip to main content', 'Skip to the good part', 'Try Cookiebot', 'Automate consent workflows', 'Contact sales'],
    nav: ['Product', 'resources', 'Pricing'],
    paragraphs: [],
  });
  // Product CTAs that merely mention cookies or consent are kept.
  assert.deepEqual(c?.quotes.ctas, ['Get started', 'Skip to the good part', 'Try Cookiebot', 'Automate consent workflows', 'Contact sales']);
  assert.deepEqual(c?.ctaVerbs, ['get', 'skip', 'try', 'automate', 'contact']);
});

test('analyzeCopy keeps a bare "Accept all" CTA when there is no consent context', () => {
  const c = analyzeCopy({
    headings: [{ level: 1, text: 'Payments made simple' }],
    ctas: ['Accept all', 'Privacy-first workflows', 'Get started'],
    nav: [],
    paragraphs: [],
  });
  // A CTA that mentions privacy is not a consent control, so no consent context.
  assert.deepEqual(c?.quotes.ctas, ['Accept all', 'Privacy-first workflows', 'Get started']);
});

test('rgbToHex and tidyDeclarations normalise state rules', () => {
  assert.equal(rgbToHex('rgb(255, 122, 51)'), '#FF7A33');
  assert.equal(rgbToHex('rgba(0, 0, 0, 0.5)'), 'rgba(0, 0, 0, 0.5)');
  assert.equal(rgbToHex('rgb(255, 89, 0) solid 2px'), '#FF5900 solid 2px');
  assert.deepEqual(tidyDeclarations({ background: 'rgb(0, 0, 0)', 'background-color': 'rgb(0, 0, 0)', outline: '2px solid red', 'outline-color': 'red' }), {
    'background-color': '#000000',
    outline: '2px solid red',
  });
});

test('contrastFix finds the nearest passing text colour', () => {
  const fix = contrastFix('#8A8F98', '#FFFFFF', 4.5);
  assert.ok(fix);
  assert.ok(fix.ratio >= 4.5);
  // Moves towards black on white, and only as far as needed.
  assert.ok(fix.ratio < 5);
  const onDark = contrastFix('#0000EE', '#0B0B0F', 4.5);
  assert.ok(onDark && onDark.ratio >= 4.5);
});

test('contrastFixes keeps only failing pairs, once each, with large-text targets', () => {
  const fixes = contrastFixes([
    { fg: '#777777', bg: '#FFFFFF', ratio: 4.48, large: true, passes: true, sample: 'a' },
    { fg: '#999999', bg: '#FFFFFF', ratio: 2.85, large: false, passes: false, sample: 'b' },
    { fg: '#999999', bg: '#FFFFFF', ratio: 2.85, large: false, passes: false, sample: 'c' },
    { fg: '#AAAAAA', bg: '#FFFFFF', ratio: 2.32, large: true, passes: false, sample: 'd' },
  ]);
  assert.equal(fixes.length, 2);
  assert.ok(fixes[0].fixedRatio! >= 4.5);
  assert.ok(fixes[1].fixedRatio! >= 3 && fixes[1].fixedRatio! < 4.5);
});

test('fontSource names one licence source or none', () => {
  assert.equal(fontSource(['fonts.gstatic.com']), 'Google Fonts');
  assert.equal(fontSource(['use.typekit.net', 'p.typekit.net']), 'Adobe Fonts');
  assert.equal(fontSource(['self-hosted']), 'self-hosted');
  assert.equal(fontSource(['fonts.gstatic.com', 'use.typekit.net']), 'unknown');
  assert.equal(fontSource([]), 'unknown');
});

test('optional sections follow the evidence', () => {
  const accessibility = analyzeMeasurement(fixture).accessibility;
  const none = optionalSections({
    motion: null,
    breakpoints: [],
    fluidType: false,
    accessibility: { ...accessibility, contrast: [], focusVisible: null, smallTargets: null },
    brandAssets: null,
  });
  assert.deepEqual(none, []);
  const some = optionalSections({
    motion: null,
    breakpoints: [768],
    fluidType: false,
    accessibility,
    brandAssets: { themeColors: [], ogImage: null, siteName: 'Acme', slogan: null, socials: [], hasManifest: false },
  });
  assert.deepEqual(some, ['Responsive', 'Accessibility']);
});

test('author facts carry exact shadows, tracking, states and contrast fixes', () => {
  const a = factsForAuthor(analyzeMeasurement(fixture));
  assert.equal(a.elevation?.flat, false);
  assert.match(a.elevation!.levels[0].shadow, /px/);
  assert.ok((a.tracking ?? []).length > 0);
  assert.ok((a.states ?? []).length > 0);
  assert.ok((a.contrastFixes ?? []).every((c) => c.fixedRatio === null || c.fixedRatio >= 3));
  assert.ok(a.sections!.includes('Accessibility'));
  // Unknown sources are left out rather than written as "unknown".
  assert.ok(a.fonts!.every((f) => f.source !== 'unknown'));
});
