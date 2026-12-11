import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { isOrdinarySessionError } from './session-errors';

describe('isOrdinarySessionError', () => {
  it('stays quiet for expired, revoked or malformed cookies', () => {
    assert.equal(isOrdinarySessionError({ code: 'auth/session-cookie-expired' }), true);
    assert.equal(isOrdinarySessionError({ errorInfo: { code: 'auth/session-cookie-revoked' } }), true);
    assert.equal(isOrdinarySessionError({ code: 'auth/argument-error' }), true);
  });

  it('flags failures on our side', () => {
    assert.equal(isOrdinarySessionError(new Error('FIREBASE_ADMIN_CREDENTIALS_B64 is not set')), false);
    assert.equal(isOrdinarySessionError({ code: 'ERR_REQUIRE_ESM' }), false);
    assert.equal(isOrdinarySessionError({ code: 'ECONNREFUSED' }), false);
    assert.equal(isOrdinarySessionError(null), false);
  });
});
