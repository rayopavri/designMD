import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractComputedStyles,
  MAX_CSS_VARIABLES,
  resolveCssVariable,
  selectCssVariables,
} from './extract-computed-styles';

test('resolveCssVariable follows chains and fallbacks', () => {
  const vars = { a: 'var(--b)', b: 'var(--c, #111111)', c: '#ff5900', d: 'var(--missing, 12px)', e: 'var(--e)' };
  assert.equal(resolveCssVariable(vars.a, vars), '#ff5900');
  assert.equal(resolveCssVariable(vars.d, vars), '12px');
  assert.equal(resolveCssVariable('var(--x, var(--c))', vars), '#ff5900');
  // Circular references stop instead of looping.
  assert.match(resolveCssVariable(vars.e, vars), /var\(/);
});

// elevenlabs.io (2026-12-29) ran the server out of memory here.
test('resolveCssVariable does not blow up on circular or fanning-out variables', () => {
  const eight = (ref: string) => Array(8).fill(`var(--${ref})`).join(' ');
  const circular = { a: eight('a'), b: eight('c'), c: eight('b'), ok: '#ff5900' };
  assert.equal(resolveCssVariable(circular.a, circular), circular.a);
  assert.match(resolveCssVariable(circular.b, circular), /var\(/);
  assert.ok(resolveCssVariable(circular.b, circular).length < 2_000);
  assert.deepEqual(selectCssVariables(circular), { ok: '#ff5900' });

  // Not circular, but every step multiplies the length by eight.
  const fan: Record<string, string> = { v0: '1px' };
  for (let i = 1; i <= 30; i += 1) fan[`v${i}`] = eight(`v${i - 1}`);
  assert.ok(resolveCssVariable(fan.v30, fan).length <= 2_000);
});

test('an inline style without a final semicolon does not run into the next one', () => {
  const html = '<p style="--marker: #fdfcfc"></p><p style="background: var(--marker)"></p><p style="color: var(--marker)"></p>';
  assert.deepEqual(extractComputedStyles(html).cssVariables, { marker: '#fdfcfc' });
});

test('selectCssVariables keeps resolved design values and drops plumbing', () => {
  const out = selectCssVariables({
    'color-brand': '#FF5900',
    'btn-bg': 'var(--color-brand)',
    primary: '222.2 84% 4.9%',
    radius: '0.75rem',
    'font-sans': 'Inter, system-ui, sans-serif',
    'font-display': 'Söhne',
    'shadow-md': '0 4px 12px rgba(0, 0, 0, 0.08)',
    'ease-out': 'cubic-bezier(0.16, 1, 0.3, 1)',
    'duration-fast': '150ms',
    'tw-ring-offset-shadow': '0 0 #0000',
    'hero-bg': 'url(/hero.png)',
    unresolved: 'var(--nowhere)',
    'z-modal': 'auto',
    'grid-area': 'main',
  });
  assert.deepEqual(out, {
    'color-brand': '#FF5900',
    'btn-bg': '#FF5900',
    primary: '222.2 84% 4.9%',
    radius: '0.75rem',
    'font-sans': 'Inter, system-ui, sans-serif',
    'font-display': 'Söhne',
    'shadow-md': '0 4px 12px rgba(0, 0, 0, 0.08)',
    'ease-out': 'cubic-bezier(0.16, 1, 0.3, 1)',
    'duration-fast': '150ms',
  });
});

test('selectCssVariables caps the list and keeps semantic names first', () => {
  const raw: Record<string, string> = {};
  for (let i = 0; i < 120; i++) raw[`size-${i}`] = `${i}px`;
  raw['color-primary'] = '#000000';
  const out = selectCssVariables(raw);
  assert.equal(Object.keys(out).length, MAX_CSS_VARIABLES);
  assert.equal(Object.keys(out)[0], 'color-primary');
});

test('extractComputedStyles reports selected variables from style blocks', () => {
  const html = `<html><head><style>:root{--brand:#0066ff;--link:var(--brand);--tw-shadow:0 0 #0000}</style></head>
    <body><div style="--gap: 24px;">x</div></body></html>`;
  assert.deepEqual(extractComputedStyles(html).cssVariables, { brand: '#0066ff', link: '#0066ff', gap: '24px' });
});
