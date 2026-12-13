import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildScreenshotQuestions, decideScreenshot, describeScreenshotCheck, SCREEN_KINDS } from './screenshot-ready';
import { parseFramePick } from '@/lib/ai/gemini';
import { parseAuthorPhasePayload } from '@/lib/generator/phase-payload';

const choice = (pick: string, p: number) => ({
  type: 'choice',
  choice: pick,
  confidence: p,
  probabilities: { [pick]: p },
});

describe('screenshot readiness (Gate 0)', () => {
  it('asks the same choice in both orders', () => {
    const q = buildScreenshotQuestions();
    const keys = (k: string) => Object.keys((q[k] as { criteria: Record<string, string> }).criteria);
    assert.deepEqual(keys('screen'), Object.keys(SCREEN_KINDS));
    assert.deepEqual(keys('screen_rev'), Object.keys(SCREEN_KINDS).reverse());
  });

  it('is ready when either ordering gives "page" enough probability', () => {
    const ans = (pa: Record<string, number>, pb: Record<string, number>) => ({
      screen: { type: 'choice', choice: top(pa), probabilities: pa },
      screen_rev: { type: 'choice', choice: top(pb), probabilities: pb },
    });
    const top = (p: Record<string, number>) => Object.entries(p).sort((x, y) => y[1] - x[1])[0][0];
    assert.deepEqual(decideScreenshot(ans({ page: 0.01, blank: 0.6, covered: 0.39 }, { page: 0.01, covered: 0.54, blank: 0.45 })), {
      ready: false,
      kind: 'blank',
      pPage: 0.01,
    });
    assert.equal(decideScreenshot(ans({ page: 0.59, loading: 0.41 }, { page: 0.3, loading: 0.7 })).ready, true);
    assert.equal(decideScreenshot(ans({ page: 0.27, loading: 0.73 }, { page: 0.23, loading: 0.77 })).ready, false);
  });

  it('treats a missing answer as ready', () => {
    assert.equal(decideScreenshot({}).ready, true);
    assert.equal(decideScreenshot({ screen: choice('loading', 1) }).ready, true);
  });

  it('describes a recovered screenshot and a held one for reviewers', () => {
    assert.match(
      describeScreenshotCheck({ firstCapture: 'loading', ready: true, frames: 5, pickedFrame: 3 }),
      /loading or intro screen; used frame 3 of 5/,
    );
    const held = describeScreenshotCheck({ firstCapture: 'notice', ready: false, frames: 5, shows: 'A WebGPU notice.' });
    assert.match(held, /notice instead of the site, not the page/);
    assert.match(held, /\(A WebGPU notice\)/);
    assert.match(held, /Not auto-published/);
    assert.match(
      describeScreenshotCheck({ firstCapture: 'blank', ready: false, skipped: 'no time left for a second capture' }),
      /No second try: no time left/,
    );
  });

  it('reads the frame picker answer and rejects out-of-range frames', () => {
    assert.deepEqual(parseFramePick('{"frame": 3, "shows": "hero"}', 5), { index: 2, shows: 'hero' });
    assert.deepEqual(parseFramePick('```json\n{"frame": 1, "shows": "x"}\n```', 2), { index: 0, shows: 'x' });
    assert.equal(parseFramePick('{"frame": 0, "shows": "none"}', 5).index, null);
    assert.equal(parseFramePick('{"frame": 6, "shows": "?"}', 5).index, null);
    assert.equal(parseFramePick('not json', 5).index, null);
  });

  it('keeps the check in the phase payload', () => {
    const payload = parseAuthorPhasePayload({
      bundleId: '00000000-0000-4000-8000-000000000000',
      brand: {},
      scrapedMarkdown: '',
      designStyles: [],
      userFeedback: null,
      screenshotCheck: { model: 'jev', firstCapture: 'loading', p: 0.9, ready: false, frames: 5 },
    });
    assert.equal(payload.screenshotCheck?.ready, false);
    assert.equal(payload.screenshotCheck?.frames, 5);
  });
});
