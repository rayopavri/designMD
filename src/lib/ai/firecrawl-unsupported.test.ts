import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { isUnsupportedSiteError } from './firecrawl';

describe('isUnsupportedSiteError', () => {
  it('recognises Firecrawl refusals for unsupported sites', () => {
    assert.equal(
      isUnsupportedSiteError(
        "Firecrawl can't scrape this site because it is currently not supported.",
      ),
      true,
    );
    assert.equal(
      isUnsupportedSiteError('This website is no longer supported, please reach out to support.'),
      true,
    );
  });

  it('ignores ordinary scrape failures', () => {
    assert.equal(isUnsupportedSiteError('Request failed with status code 403'), false);
    assert.equal(isUnsupportedSiteError('firecrawl scrape timed out after 38000ms'), false);
    assert.equal(isUnsupportedSiteError('Unsupported image format'), false);
  });
});
