import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { missingProductionKeys } from './env-check';

const full = {
  AI_PROVIDER: 'google' as const,
  GEMINI_API_KEY: 'g',
  ANTHROPIC_API_KEY: 'a',
  FIRECRAWL_API_KEY: 'f',
  FIREBASE_ADMIN_CREDENTIALS_B64: 'b',
  RESEND_API_KEY: 'r',
  SUPABASE_URL: 'https://x.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 's',
  ALERT_EMAIL: 'ops@example.com',
};

describe('missingProductionKeys', () => {
  it('is empty when everything is set', () => {
    assert.deepEqual(missingProductionKeys(full), []);
  });

  it('names each missing key and what it breaks', () => {
    const missing = missingProductionKeys({ ...full, ANTHROPIC_API_KEY: undefined, ALERT_EMAIL: undefined });
    assert.deepEqual(missing.map((m) => m.key), ['ANTHROPIC_API_KEY', 'ALERT_EMAIL']);
    assert.match(missing[0].neededFor, /companion/);
  });

  it('asks for the OpenRouter key instead of Gemini when OpenRouter is selected', () => {
    const missing = missingProductionKeys({ ...full, AI_PROVIDER: 'openrouter', GEMINI_API_KEY: undefined });
    assert.deepEqual(missing.map((m) => m.key), ['OPENROUTER_API_KEY']);
  });
});
