import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  businessProfileMarkdown,
  businessSearchText,
  sanitizeBusinessProfile,
} from './business-profile';

test('sanitizeBusinessProfile keeps a valid profile and trims, dedupes and caps lists', () => {
  const p = sanitizeBusinessProfile({
    type: 'saas',
    industry: 'finance-payments',
    niche: '  payments   infrastructure for internet businesses ',
    offerings: ['Payments', 'payments', 'Billing', '', 42, 'Connect', 'Issuing', 'Radar', 'Terminal', 'Atlas'],
    features: ['Fraud prevention'],
    pricingModel: 'usage-based',
    keywords: ['Payment Processing', 'checkout', 'CHECKOUT'],
  });
  assert.ok(p);
  assert.equal(p.niche, 'payments infrastructure for internet businesses');
  assert.deepEqual(p.offerings, ['Payments', 'Billing', 'Connect', 'Issuing', 'Radar', 'Terminal']);
  assert.deepEqual(p.keywords, ['payment processing', 'checkout']);
  assert.equal(p.pricingModel, 'usage-based');
});

test('sanitizeBusinessProfile maps unknown enum values to other / not-shown', () => {
  const p = sanitizeBusinessProfile({ type: 'bank', industry: 'fintech', niche: 'a bank', pricingModel: 'cheap' });
  assert.ok(p);
  assert.equal(p.type, 'other');
  assert.equal(p.industry, 'other');
  assert.equal(p.pricingModel, 'not-shown');
  assert.deepEqual(p.offerings, []);
});

test('sanitizeBusinessProfile drops empty or malformed input', () => {
  assert.equal(sanitizeBusinessProfile(null), null);
  assert.equal(sanitizeBusinessProfile('saas'), null);
  assert.equal(sanitizeBusinessProfile([]), null);
  assert.equal(sanitizeBusinessProfile({ type: 'nope', industry: 'nope', niche: '  ' }), null);
});

test('businessSearchText and businessProfileMarkdown read the profile', () => {
  const p = sanitizeBusinessProfile({
    type: 'service-business',
    industry: 'food-beverage',
    niche: 'ramen restaurant in Berlin',
    offerings: ['Dine-in', 'Takeaway'],
    features: [],
    pricingModel: 'not-shown',
    keywords: ['ramen'],
  });
  assert.equal(
    businessSearchText(p),
    'service business · food beverage · ramen restaurant in Berlin · Dine-in · Takeaway · ramen',
  );
  const md = businessProfileMarkdown(p);
  assert.ok(md.includes('- Business type: service business'));
  assert.ok(md.includes('- Offerings: Dine-in, Takeaway'));
  assert.ok(!md.some((l) => l.startsWith('- Pricing')));
  assert.equal(businessSearchText(null), '');
  assert.deepEqual(businessProfileMarkdown(undefined), []);
});
