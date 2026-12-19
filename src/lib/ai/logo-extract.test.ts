import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isUiIconLogo, pickBrandLogoUrl } from './logo-extract';

const svgUrl = (svg: string) => `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;

// What Firecrawl returned as the hubris.live logo: a stroked "+" icon with
// computed styles inlined on each path.
const PLUS_ICON = svgUrl(
  '<svg xmlns="http://www.w3.org/2000/svg" class="i" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">' +
    '<path d="M12 4V20" style="fill: none !important; stroke: rgb(7, 10, 17) !important;"/>' +
    '<path d="M20 12L4 12" style="fill: none !important; stroke: rgb(7, 10, 17) !important;"/></svg>',
);
const FILLED_MARK = svgUrl(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="#070A11"><path d="M0 0H100V100H0Z"/></svg>',
);

test('isUiIconLogo rejects a stroked, fill-less inline SVG icon', () => {
  assert.equal(isUiIconLogo(PLUS_ICON), true);
  assert.equal(
    isUiIconLogo(svgUrl('<svg viewBox="0 0 24 24" stroke="black"><line x1="0" y1="0" x2="24" y2="24"/></svg>')),
    true,
  );
});

test('isUiIconLogo keeps filled marks, mixed SVGs and non-SVG URLs', () => {
  assert.equal(isUiIconLogo(FILLED_MARK), false);
  // Default SVG fill is black, so a path with no fill attribute is filled.
  assert.equal(isUiIconLogo(svgUrl('<svg viewBox="0 0 10 10"><path d="M0 0H10V10Z"/></svg>')), false);
  assert.equal(
    isUiIconLogo(svgUrl('<svg fill="none" viewBox="0 0 10 10"><path d="M0 0H10" stroke="red"/><circle cx="5" cy="5" r="2" fill="red"/></svg>')),
    false,
  );
  assert.equal(
    isUiIconLogo(`data:image/svg+xml;base64,${Buffer.from('<svg><rect width="4" height="4"/></svg>').toString('base64')}`),
    false,
  );
  assert.equal(isUiIconLogo('https://example.com/logo.svg'), false);
  assert.equal(isUiIconLogo('data:image/png;base64,iVBORw0KGgo='), false);
  assert.equal(isUiIconLogo(null), false);
});

test('pickBrandLogoUrl falls back past a UI icon', () => {
  assert.equal(pickBrandLogoUrl(PLUS_ICON, null, 'https://x.com/og.png'), 'https://x.com/og.png');
  assert.equal(pickBrandLogoUrl(PLUS_ICON, 'https://x.com/favicon.ico', 'https://x.com/og.png'), 'https://x.com/favicon.ico');
  assert.equal(pickBrandLogoUrl(FILLED_MARK, 'https://x.com/favicon.ico'), FILLED_MARK);
  assert.equal(pickBrandLogoUrl(undefined, null, null), null);
});
