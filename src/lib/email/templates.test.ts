import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { escapeHtml, renderEmailHtml } from './layout';
import { bundleApprovedEmail, bundleRejectedEmail, discoverySummaryEmail, welcomeEmail } from './templates';

describe('transactional email templates', () => {
  it('escapes every dynamic value in HTML', () => {
    const email = bundleRejectedEmail({
      title: '<img src=x onerror=alert(1)>',
      reason: 'Too close to "Acme" & <script>',
      accountUrl: 'https://uiuxskills.com/account/bundles',
    });
    assert.ok(!email.html.includes('<img src=x'));
    assert.ok(!email.html.toLowerCase().includes('<script'));
    assert.match(email.html, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.match(email.html, /Too close to &quot;Acme&quot; &amp; &lt;script&gt;/);
    // Plaintext keeps the raw words.
    assert.match(email.text, /> Too close to "Acme" & <script>/);
  });

  it('never puts a non-http link in an href', () => {
    const html = renderEmailHtml({
      preheader: 'p',
      heading: 'h',
      blocks: [{ kind: 'list', items: [{ label: 'bad', href: 'javascript:alert(1)' }] }],
      cta: { label: 'Go', href: 'javascript:alert(2)' },
    });
    assert.doesNotMatch(html, /javascript:/);
  });

  it('greets by first name and links to generate', () => {
    const email = welcomeEmail({ displayName: 'Ada Lovelace', appUrl: 'https://uiuxskills.com' });
    assert.match(email.html, /Welcome, Ada/);
    assert.match(email.html, /https:\/\/uiuxskills\.com\/generate/);
    assert.equal(welcomeEmail({ displayName: null, appUrl: 'https://uiuxskills.com' }).subject, 'Welcome to UIUXskills');
  });

  it('names the bundle in the approved subject', () => {
    const email = bundleApprovedEmail({ title: 'Linear', bundleUrl: 'https://uiuxskills.com/library/linear' });
    assert.equal(email.subject, 'Linear is now in the UIUXskills library');
  });

  it('summarises discovery with counts and top candidates', () => {
    const email = discoverySummaryEmail({
      awaitingReview: 1,
      newThisWeek: 4,
      rejectedThisWeek: 2,
      top: [
        { url: 'https://rocket.dev', title: 'Show HN: Rocket', source: 'hackernews', compositeScore: 81, suggestedCategory: 'productivity-saas' },
      ],
      reviewUrl: 'https://uiuxskills.com/admin/discovery',
    });
    assert.equal(email.subject, 'Discovery: 1 site to review');
    assert.match(email.text, /found 4 new sites and screened out 2\. 1 is waiting/);
    assert.match(email.text, /Score 81 · productivity-saas · Hacker News/);
  });

  it('escapes the five HTML-significant characters', () => {
    assert.equal(escapeHtml(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  });
});
