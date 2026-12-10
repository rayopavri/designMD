import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { existingBundleMessage, rateLimitSignInPrompt, startErrorMessage } from './start-errors';

describe('startErrorMessage', () => {
  it('never shows a raw code', () => {
    for (const code of ['rate_limit_unavailable', 'database_unavailable', 'queue_unavailable', 'invalid_request', 'payload_too_large', 'generation_failed', 'something_new', undefined]) {
      const message = startErrorMessage(503, code);
      assert.doesNotMatch(message, /_/, `${code} → ${message}`);
    }
  });

  it('blames our side for server problems and the input for bad requests', () => {
    assert.match(startErrorMessage(503, 'queue_unavailable'), /our side/);
    assert.match(startErrorMessage(500, undefined), /our side/);
    assert.match(startErrorMessage(400, 'invalid_request'), /website/);
    assert.match(startErrorMessage(413, undefined), /too large/);
  });
});

describe('existingBundleMessage', () => {
  it('has distinct copy per reason and a safe default', () => {
    const reasons = ['published', 'yours', 'in_progress', 'in_review', 'draft_held', 'draft_private', 'draft_stale_sign_in'];
    assert.equal(new Set(reasons.map(existingBundleMessage)).size, reasons.length);
    assert.equal(existingBundleMessage(undefined), existingBundleMessage('in_progress'));
  });
});

describe('rateLimitSignInPrompt', () => {
  it('does not claim the free run is used when the network cap was hit', () => {
    assert.doesNotMatch(rateLimitSignInPrompt('network_hourly'), /used your free/);
    assert.match(rateLimitSignInPrompt('free_used'), /used your free/);
    assert.match(rateLimitSignInPrompt(undefined), /used your free/);
  });
});
