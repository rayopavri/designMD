import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareViewports, optionalSections, type AuthorFacts } from './measure-analysis';
import { insertResponsiveFacts, mobileTable } from '@/lib/ai/generate-design-md';
import type { PageMeasurement } from './measure-page';

const page = (w: number, layout: PageMeasurement['layout'], bodySize: number): PageMeasurement => ({
  v: 1,
  viewport: { w, h: 900, docH: 3000 },
  typography: [{ family: 'Inter', size: bodySize, weight: 400, lh: '1.5', ls: 'normal', tt: 'none', features: '', chars: 5000, roles: { body: 10 } }],
  layout,
});

test('compares header, type, margins, padding and columns', () => {
  const desktop = page(1440, { navLinks: 5, menuButton: false, h1Size: 64, h1Left: 48, sectionPad: 96, columns: { '3': 4 } }, 16);
  const mobile = page(390, { navLinks: 1, menuButton: true, h1Size: 36, h1Left: 20, sectionPad: 48, columns: { '1': 9, '2': 4 } }, 16);
  const facts = compareViewports(desktop, mobile);
  assert.ok(facts);
  assert.equal(facts.viewport, 390);
  const row = (a: string) => facts.rows.find((r) => r.aspect === a);
  assert.deepEqual(row('Header navigation'), { aspect: 'Header navigation', desktop: '5 header links', mobile: '1 header link + menu button' });
  assert.equal(row('H1 size')?.mobile, '36px');
  assert.equal(row('Side margin (at the H1)')?.desktop, '48px');
  assert.equal(row('Section top padding')?.mobile, '48px');
  assert.equal(row('Rows of repeated items')?.desktop, 'mostly 3 per row');
  assert.equal(row('Rows of repeated items')?.mobile, 'mostly 1 per row, some 2 per row');
});

test('no comparison without a narrower measured viewport or enough rows', () => {
  const d = page(1440, { navLinks: 5, menuButton: false, h1Size: 64, h1Left: 48, sectionPad: 96, columns: {} }, 16);
  assert.equal(compareViewports(d, page(1440, d.layout, 16)), null);
  assert.equal(compareViewports(d, { v: 1, viewport: { w: 390, h: 844, docH: 2000 } }), null);
});

test('responsive table is written into the Responsive section by code', () => {
  const facts = { mobile: { viewport: 390, rows: [{ aspect: 'H1 size', desktop: '64px', mobile: '36px' }] } } as AuthorFacts;
  assert.match(mobileTable(facts), /\| H1 size \| 64px \| 36px \|/);
  const md = '## Layout\n\nGrid.\n\n## Responsive\n\nBreakpoints.\n';
  const out = insertResponsiveFacts(md, facts);
  assert.ok(out.indexOf('| H1 size') > out.indexOf('## Responsive') && out.indexOf('| H1 size') < out.indexOf('Breakpoints.'));
  assert.equal(insertResponsiveFacts('## Layout\n', facts), '## Layout\n');
  assert.ok(optionalSections({ motion: null, breakpoints: [], fluidType: false, accessibility: { contrast: [] } as never, brandAssets: null, mobile: facts.mobile }).includes('Responsive'));
});

test('a model-written desktop-vs-mobile table is replaced by the measured one', () => {
  const facts = { mobile: { viewport: 360, rows: [{ aspect: 'H1 size', desktop: '54px', mobile: '36px' }] } } as AuthorFacts;
  const md = [
    '## Responsive', '',
    '| Aspect | Desktop | Mobile |', '| --- | --- | --- |', '| H1 size | 54px | 36px |', '',
    '| Breakpoint | Width | What changes |', '| --- | --- | --- |', '| Phone | below 810px | H1 drops to 36px |', '',
    '## Accessibility', '', 'x', '',
  ].join('\n');
  const out = insertResponsiveFacts(md, facts);
  assert.equal(out.match(/\| H1 size \|/g)?.length, 1);
  assert.match(out, /\| Phone \| below 810px \|/);
  assert.match(out, /## Accessibility\n\nx/);
});
