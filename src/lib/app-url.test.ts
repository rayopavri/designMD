import { test } from 'node:test';
import assert from 'node:assert/strict';

import { normalizeAppUrl } from './app-url';

test('app URL loses trailing slashes and whitespace', () => {
  assert.equal(normalizeAppUrl('https://uiuxskills.com/'), 'https://uiuxskills.com');
  assert.equal(normalizeAppUrl(' https://uiuxskills.com//\n'), 'https://uiuxskills.com');
  assert.equal(normalizeAppUrl('https://uiuxskills.com'), 'https://uiuxskills.com');
  assert.equal(normalizeAppUrl(undefined), undefined);
});
