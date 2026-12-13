import { test } from 'node:test';
import assert from 'node:assert/strict';

import { signInOrigin } from './sign-in-origin';
import { env } from '@/lib/env';

const at = (url: string) => ({ nextUrl: new URL(url) }) as Parameters<typeof signInOrigin>[0];

test('sign-in link returns to the uiuxskills.com site it was requested from', () => {
  assert.equal(signInOrigin(at('https://uiuxskills.com/api/auth/email-link')), 'https://uiuxskills.com');
  assert.equal(signInOrigin(at('https://www.uiuxskills.com/api/auth/email-link')), 'https://www.uiuxskills.com');
});

test('any other host falls back to the configured app URL', () => {
  assert.equal(signInOrigin(at('https://evil.example/api/auth/email-link')), env.NEXT_PUBLIC_APP_URL);
});
