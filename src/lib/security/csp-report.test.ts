import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeCspReport } from './csp-report';

describe('summarizeCspReport', () => {
  it('reads the older csp-report shape and drops the query string', () => {
    const text = JSON.stringify({
      'csp-report': {
        'document-uri': 'https://uiuxskills.com/library/x?token=secret',
        'effective-directive': 'script-src-elem',
        'blocked-uri': 'https://evil.example/a.js',
      },
    });
    assert.deepEqual(summarizeCspReport(text), [
      'script-src-elem blocked https://evil.example/a.js on /library/x',
    ]);
  });

  it('reads the Reporting API shape', () => {
    const text = JSON.stringify([
      { type: 'csp-violation', body: { documentURL: 'https://uiuxskills.com/', effectiveDirective: 'frame-src', blockedURL: 'https://x.example' } },
    ]);
    assert.deepEqual(summarizeCspReport(text), ['frame-src blocked https://x.example on /']);
  });

  it('ignores junk', () => {
    assert.deepEqual(summarizeCspReport('not json'), []);
    assert.deepEqual(summarizeCspReport('{"hello":1}'), []);
  });
});
