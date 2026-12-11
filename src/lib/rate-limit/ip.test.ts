import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getClientIp, rateLimitBucket } from './ip';

function makeReq(headers: Record<string, string>): Request {
  return new Request('https://example.com', { headers });
}

describe('getClientIp', () => {
  it('reads the first entry from x-forwarded-for', () => {
    const req = makeReq({ 'x-forwarded-for': '203.0.113.1, 70.41.3.18, 150.172.238.178' });
    assert.equal(getClientIp(req), '203.0.113.1');
  });

  it('trims whitespace from x-forwarded-for entries', () => {
    const req = makeReq({ 'x-forwarded-for': '  203.0.113.1  , 70.41.3.18' });
    assert.equal(getClientIp(req), '203.0.113.1');
  });

  it('falls back to x-real-ip', () => {
    const req = makeReq({ 'x-real-ip': '198.51.100.1' });
    assert.equal(getClientIp(req), '198.51.100.1');
  });

  it('prefers x-forwarded-for over x-real-ip', () => {
    const req = makeReq({
      'x-forwarded-for': '203.0.113.1',
      'x-real-ip': '198.51.100.1',
    });
    assert.equal(getClientIp(req), '203.0.113.1');
  });

  it('returns unknown when no header is present', () => {
    const req = makeReq({});
    assert.equal(getClientIp(req), 'unknown');
  });
});

describe('rateLimitBucket', () => {
  it('keeps IPv4 as-is', () => {
    assert.equal(rateLimitBucket('203.0.113.9'), '203.0.113.9');
    assert.equal(rateLimitBucket('::ffff:203.0.113.9'), '203.0.113.9');
  });

  it('groups IPv6 addresses by /64', () => {
    const a = rateLimitBucket('2001:db8:abcd:12:1::1');
    const b = rateLimitBucket('2001:0db8:abcd:0012:ffff:ffff:ffff:ffff');
    assert.equal(a, '2001:db8:abcd:12::/64');
    assert.equal(a, b);
    assert.notEqual(a, rateLimitBucket('2001:db8:abcd:13::1'));
    assert.equal(rateLimitBucket('[2001:db8::1]'), '2001:db8:0:0::/64');
    assert.equal(rateLimitBucket('fe80::1%eth0'), 'fe80:0:0:0::/64');
  });

  it('getClientIp returns the bucket of the first forwarded address', () => {
    const req = new Request('https://x.test', { headers: { 'x-forwarded-for': '2001:db8:1:2:3:4:5:6, 10.0.0.1' } });
    assert.equal(getClientIp(req), '2001:db8:1:2::/64');
  });
});
