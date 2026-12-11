import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alertPath, errorAlertText, sendErrorAlert } from './error-alert';

test('alertPath drops the query string', () => {
  assert.equal(alertPath('/auth/callback?oobCode=secret&returnTo=/x'), '/auth/callback');
  assert.equal(alertPath('/library/a'), '/library/a');
});

test('errorAlertText names the route and never includes the query', () => {
  const text = errorAlertText({
    message: 'boom',
    digest: '123',
    path: '/api/x?token=abc',
    method: 'POST',
    routePath: '/api/x',
    routeType: 'route',
  });
  assert.match(text, /POST \/api\/x/);
  assert.match(text, /Digest: 123/);
  assert.doesNotMatch(text, /token=abc/);
});

test('sendErrorAlert does nothing outside production', async () => {
  assert.equal(await sendErrorAlert({ message: 'x', path: '/', method: 'GET' }), false);
});
