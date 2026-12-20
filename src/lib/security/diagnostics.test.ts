import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  safeDiagnosticErrorDetail,
  safeDiagnosticErrorDetailWithCode,
  safeDiagnosticUrl,
  safeGenerationErrorDetail,
  safePersistedGenerationErrorDetail,
  safePerfDiagnosticValue,
} from './diagnostics';

describe('diagnostic redaction', () => {
  const credentialBearingUrl =
    'https://firecrawl-user:firecrawl-secret@private.example.test:8443/page?token=query-token#fragment';
  const providerPayload =
    'prompt=private system prompt authorization=Bearer provider-token request=https://api.example.test/v1';

  it('keeps only an allowlisted error type from provider failures', () => {
    const detail = safeDiagnosticErrorDetail(new TypeError(`${providerPayload} ${credentialBearingUrl}`));

    assert.equal(detail, 'diagnostic_error type=TypeError');
    assert.doesNotMatch(detail, /prompt|authorization|token|secret|private\.example|api\.example/i);
  });

  it('names a QStash daily quota failure without its message', () => {
    const err = new Error(`Exceeded daily rate limit. ${providerPayload}`);
    err.name = 'QstashDailyRatelimitError';
    const detail = safeGenerationErrorDetail(err);

    assert.equal(detail, 'generation_error type=QstashDailyRatelimitError');
    assert.doesNotMatch(detail, /prompt|authorization|token/i);
    // Persisted job errors in this form survive admin redaction.
    assert.equal(safePersistedGenerationErrorDetail(detail), detail);
  });

  it('keeps a namespaced provider error code but drops anything else in that field', () => {
    const firebase = Object.assign(new Error(providerPayload), { code: 'auth/unauthorized-continue-uri' });
    assert.equal(
      safeDiagnosticErrorDetailWithCode(firebase),
      'diagnostic_error type=Error code=auth/unauthorized-continue-uri',
    );
    for (const code of ['someone@example.test', 'auth/bad code', 'https://x.test/a', 42, 'auth/x\nforged=1']) {
      assert.equal(
        safeDiagnosticErrorDetailWithCode(Object.assign(new Error('x'), { code })),
        'diagnostic_error type=Error',
      );
    }
    assert.equal(safeDiagnosticErrorDetailWithCode('thrown string'), 'diagnostic_error type=non_error_throw');
  });

  it('reduces URLs to their origin and rejects malformed values', () => {
    assert.equal(safeDiagnosticUrl(credentialBearingUrl), 'https://private.example.test:8443');
    assert.equal(safeDiagnosticUrl('https://example.test/line\nbreak'), 'invalid-url');
    assert.equal(safeDiagnosticUrl('not a URL'), 'invalid-url');
  });

  it('keeps perf error fields allowlisted and prevents log-line injection', () => {
    assert.equal(
      safePerfDiagnosticValue('error', `${providerPayload}\nforged=value`),
      'diagnostic_error type=non_error_throw',
    );
    assert.equal(safePerfDiagnosticValue('reason', 'payload\nforged=value'), 'payload forged=value');
  });

  it('removes C1 controls and Unicode line separators from diagnostic fields', () => {
    assert.equal(
      safePerfDiagnosticValue('reason', 'payload\u0085forged=one\u2028forged=two\u2029forged=three'),
      'payload forged=one forged=two forged=three',
    );
    const unsafeUrl = 'https://example.test/path\u0085forged';
    assert.equal(safeDiagnosticUrl(unsafeUrl), 'invalid-url');
  });

  it('removes Unicode format controls from generic fields and rejects them in URLs', () => {
    assert.equal(
      safePerfDiagnosticValue('reason', 'payload\u202eforged\u2066one\u200btwo\ufeffthree'),
      'payload forged one two three',
    );
    assert.equal(safeDiagnosticUrl('https://example.test/path\u202eforged'), 'invalid-url');
  });

  it('redacts historical persisted job errors before admin projection', () => {
    assert.equal(
      safePersistedGenerationErrorDetail('generation_error type=TimeoutError'),
      'generation_error type=TimeoutError',
    );
    assert.equal(
      safePersistedGenerationErrorDetail(
        'Provider rejected prompt=private system prompt authorization=Bearer provider-token\u2028forged',
      ),
      'generation_failed',
    );
    assert.equal(safePersistedGenerationErrorDetail(null), null);
  });
});
