import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import Firecrawl, { SdkError } from '@mendable/firecrawl-js';

// env.ts validates at import time, so the key must exist before firecrawl.ts loads.
process.env.FIRECRAWL_API_KEY ??= 'test-firecrawl-key';

type FirecrawlModule = typeof import('./firecrawl');
let fc: FirecrawlModule;

const originalScrape = Firecrawl.prototype.scrape;
let scrapeCalls = 0;

/** Each scrape call throws the next error in the list (the last one repeats). */
function rejectScrapes(...errors: Error[]): void {
  scrapeCalls = 0;
  Firecrawl.prototype.scrape = (async () => {
    const error = errors[Math.min(scrapeCalls, errors.length - 1)];
    scrapeCalls += 1;
    throw error;
  }) as typeof Firecrawl.prototype.scrape;
}

async function scrapeFailure(url: string): Promise<string> {
  try {
    await fc.scrapeUrl(url);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  assert.fail('scrapeUrl should have thrown');
}

describe('Firecrawl refusal classification', () => {
  before(async () => {
    fc = await import('./firecrawl');
  });

  afterEach(() => {
    Firecrawl.prototype.scrape = originalScrape;
  });

  after(() => {
    Firecrawl.prototype.scrape = originalScrape;
  });

  it('recognises unsupported-site wording in its known variants', () => {
    for (const message of [
      "Firecrawl can't scrape this site because it is currently not supported.",
      'This website is not currently supported.',
      'This website is no longer supported, please reach out to help@firecrawl.com.',
      'We do not support this site.',
    ]) {
      assert.equal(fc.isUnsupportedSiteError(new Error(message)), true, message);
    }
    assert.equal(fc.isUnsupportedSiteError(new Error('Unsupported image format')), false);
  });

  it('treats a site-specific 4xx as refused, but not our own account errors', () => {
    assert.equal(fc.isAccessRefusedError(new SdkError('Some new wording', 403)), true);
    assert.equal(fc.isAccessRefusedError(new SdkError('Some new wording', 451)), true);
    for (const status of [400, 401, 402, 408, 429]) {
      assert.equal(fc.isAccessRefusedError(new SdkError('Some new wording', status)), false, String(status));
    }
    assert.equal(fc.isAccessRefusedError(new SdkError('Internal error', 500)), false);
  });

  it('tells a missing page and a down site apart from a block', () => {
    const page = (statusCode: number | null, html = '<h1>Acme</h1>') => ({ statusCode, markdown: 'Acme', html });
    assert.match(fc.pageStatusFailure(page(404)) ?? '', /^SITE_NOT_FOUND/);
    assert.match(fc.pageStatusFailure(page(410)) ?? '', /^SITE_NOT_FOUND/);
    assert.match(fc.pageStatusFailure(page(502)) ?? '', /^SITE_DOWN/);
    assert.match(fc.pageStatusFailure(page(522)) ?? '', /^SITE_DOWN/);
    // Cloudflare serves its challenge as a 503: that is a block, not an outage.
    assert.equal(fc.pageStatusFailure(page(503, '<div class="cf-turnstile">Just a moment</div>')), null);
    assert.equal(fc.pageStatusFailure(page(200)), null);
    assert.equal(fc.pageStatusFailure(page(null)), null);
  });

  it('fails an unsupported site fast with SITE_UNSUPPORTED', async () => {
    rejectScrapes(new SdkError('This website is not currently supported.', 403));
    const message = await scrapeFailure('https://aa.com');
    assert.match(message, /^SITE_UNSUPPORTED/);
    assert.equal(scrapeCalls, 1, 'no retries for a provider-unsupported site');
  });

  it('tags an unrecognised 403 refusal as SITE_BLOCKED after the enhanced retry', async () => {
    rejectScrapes(new SdkError('Wording we have never seen', 403));
    const message = await scrapeFailure('https://blocked.example');
    assert.match(message, /^SITE_BLOCKED/);
  });

  it('classifies a refusal that only appears on the no-actions retry', async () => {
    rejectScrapes(
      new SdkError('Something odd happened', 500),
      new SdkError('Wording we have never seen', 451),
    );
    const message = await scrapeFailure('https://refused.example');
    assert.match(message, /^SITE_BLOCKED/);
    assert.equal(scrapeCalls, 2);
  });

  it('fails a blocked site at once, without the paid proxy retry, on economy runs', async () => {
    rejectScrapes(new SdkError('Wording we have never seen', 403));
    let message = '';
    try {
      await fc.scrapeUrl('https://blocked.example', { escalateBlocked: false });
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    assert.match(message, /^SITE_BLOCKED/);
    assert.equal(scrapeCalls, 1, 'no enhanced-proxy retry');
  });

  it('keeps a Firecrawl rate limit (429) an ordinary failure on economy runs, not SITE_BLOCKED', async () => {
    rejectScrapes(new SdkError('Rate limit exceeded', 429));
    let message = '';
    try {
      await fc.scrapeUrl('https://busy.example', { escalateBlocked: false });
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    assert.doesNotMatch(message, /^SITE_BLOCKED/);
    assert.match(message, /Rate limit exceeded/);
    assert.equal(scrapeCalls, 1, 'no enhanced-proxy retry');
  });

  it('fails a soft-blocked page without a retry on economy runs', async () => {
    scrapeCalls = 0;
    Firecrawl.prototype.scrape = (async () => {
      scrapeCalls += 1;
      return { markdown: 'Just a moment...', html: '<div class="cf-turnstile"></div>', metadata: { statusCode: 200 } };
    }) as unknown as typeof Firecrawl.prototype.scrape;
    let message = '';
    try {
      await fc.scrapeUrl('https://challenge.example', { escalateBlocked: false });
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    assert.match(message, /^SITE_BLOCKED/);
    assert.equal(scrapeCalls, 1, 'no enhanced-proxy retry');
  });

  it('leaves our own account problems as ordinary failures', async () => {
    rejectScrapes(new SdkError('Insufficient credits', 402));
    const message = await scrapeFailure('https://example.com');
    assert.doesNotMatch(message, /^SITE_/);
  });
});
