import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  parseScreenshotWait,
  SCREENSHOT_WAITS,
  SCREENSHOT_WAIT_LABELS,
  screenshotWaitMaxMs,
  SETTLE_MAX_MS,
  settleScript,
} from './screenshot-wait';

describe('screenshot wait', () => {
  it('reads known waits and falls back to standard', () => {
    assert.equal(parseScreenshotWait('settle'), 'settle');
    assert.equal(parseScreenshotWait('10'), '10');
    assert.equal(parseScreenshotWait(20), '20');
    assert.equal(parseScreenshotWait('999'), 'standard');
    assert.equal(parseScreenshotWait(undefined), 'standard');
    assert.equal(parseScreenshotWait({}), 'standard');
  });

  it('adds no time for standard and caps the others', () => {
    assert.equal(screenshotWaitMaxMs('standard'), 0);
    assert.equal(screenshotWaitMaxMs('settle'), SETTLE_MAX_MS);
    assert.equal(screenshotWaitMaxMs('5'), 5_000);
    assert.equal(screenshotWaitMaxMs('20'), 20_000);
  });

  it('labels every option', () => {
    for (const w of SCREENSHOT_WAITS) assert.ok(SCREENSHOT_WAIT_LABELS[w]);
  });

  it('builds a script that parses as one expression', () => {
    // Firecrawl runs it as a plain script and awaits the promise it evaluates to.
    assert.doesNotThrow(() => new Function(`return ${settleScript(1000, 100)};`));
    assert.match(settleScript(1234, 56), /const max = 1234;[\s\S]*const quiet = 56;/);
  });
});
