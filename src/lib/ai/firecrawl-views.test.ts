import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fullPageView, SUBPAGE_SHOT_ORDER } from './firecrawl';
import { sliceRanges } from './gemini';

describe('extra views of the site', () => {
  it('turns the full-page screenshot into one sliced view', () => {
    assert.deepEqual(fullPageView(['full.png', 'other.png']), [
      { kind: 'below-fold', label: 'The homepage further down', url: 'full.png', slices: true },
    ]);
    assert.deepEqual(fullPageView(undefined), []);
    assert.deepEqual(fullPageView([]), []);
  });

  it('skips the first screen and cuts short pages back to back', () => {
    assert.deepEqual(sliceRanges(900), []);
    assert.deepEqual(sliceRanges(1000), []);
    assert.deepEqual(sliceRanges(2000), [{ top: 900, height: 1100 }]);
    assert.deepEqual(sliceRanges(4600), [
      { top: 900, height: 1800 },
      { top: 2700, height: 1800 },
    ]);
  });

  it('spreads three slices from below the fold to the footer on a long page', () => {
    const r = sliceRanges(15_000);
    assert.equal(r.length, 3);
    assert.equal(r[0].top, 900);
    assert.equal(r[2].top + r[2].height, 15_000);
    assert.ok(r[1].top > r[0].top + 1800 && r[1].top < r[2].top);
  });

  it('screenshots the subpage most likely to show forms, tables or plan cards', () => {
    assert.equal(SUBPAGE_SHOT_ORDER[0], 'pricing');
  });
});
