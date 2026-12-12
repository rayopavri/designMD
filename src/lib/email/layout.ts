/**
 * Shared layout for UIUXskills transactional email.
 *
 * Same look as the sign-in email (sign-in-email.ts): light page, white card,
 * ink pill button, inline styles only (clients strip <style>), no remote
 * images, and a plaintext alternative. Every dynamic value is HTML-escaped
 * here, so templates can pass bundle titles, reviewer notes or candidate
 * names straight through.
 */

const INK = '#0A0A0B';
const ON_INK = '#FFFFFF';
const BODY = '#3C3C40';
const MUTED = '#6B6B70';
const BORDER = '#E6E6E3';
const PAGE = '#F5F5F2';
const LINK = '#3A6EA5';
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Only http(s) links go into an href; anything else becomes the home page. */
function safeHref(href: string): string {
  try {
    const url = new URL(href);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : 'https://uiuxskills.com';
  } catch {
    return 'https://uiuxskills.com';
  }
}

export type EmailBlock =
  | { kind: 'paragraph'; text: string }
  /** A quoted note, e.g. an editor's rejection reason. */
  | { kind: 'quote'; text: string }
  | { kind: 'list'; items: { label: string; href?: string; detail?: string }[] };

export interface EmailContent {
  /** Hidden preview line most clients show next to the subject. */
  preheader: string;
  heading: string;
  blocks: EmailBlock[];
  cta?: { label: string; href: string };
  footnote?: string;
}

function blockHtml(block: EmailBlock): string {
  switch (block.kind) {
    case 'paragraph':
      return `<p style="margin:12px 0 0 0;font-size:15px;line-height:1.55;color:${BODY};">${escapeHtml(block.text)}</p>`;
    case 'quote':
      return `<p style="margin:16px 0 0 0;padding:12px 14px;border-left:3px solid ${BORDER};background:${PAGE};font-size:14px;line-height:1.55;color:${BODY};white-space:pre-wrap;">${escapeHtml(block.text)}</p>`;
    case 'list':
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:16px;border-top:1px solid ${BORDER};">${block.items
        .map((item) => {
          const label = item.href
            ? `<a href="${escapeHtml(safeHref(item.href))}" style="color:${INK};font-weight:500;text-decoration:none;">${escapeHtml(item.label)}</a>`
            : `<span style="color:${INK};font-weight:500;">${escapeHtml(item.label)}</span>`;
          const detail = item.detail
            ? `<div style="margin-top:2px;font-size:13px;line-height:1.5;color:${MUTED};">${escapeHtml(item.detail)}</div>`
            : '';
          return `<tr><td style="padding:10px 0;border-bottom:1px solid ${BORDER};font-size:14px;line-height:1.45;">${label}${detail}</td></tr>`;
        })
        .join('')}</table>`;
  }
}

export function renderEmailHtml(content: EmailContent): string {
  const cta = content.cta
    ? `<tr><td style="padding:24px 32px 8px 32px;"><a href="${escapeHtml(safeHref(content.cta.href))}" style="display:inline-block;background:${INK};color:${ON_INK};text-decoration:none;font-size:15px;font-weight:500;padding:13px 26px;border-radius:999px;">${escapeHtml(content.cta.label)} &rarr;</a></td></tr>`
    : '';
  const footnote = content.footnote
    ? `<p style="margin:0;font-size:12px;line-height:1.55;color:${MUTED};">${escapeHtml(content.footnote)}</p>`
    : '';
  return `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:${PAGE};font-family:${FONT};">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(content.preheader)}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${PAGE};padding:32px 0;">
      <tr>
        <td align="center">
          <table role="presentation" width="480" cellpadding="0" cellspacing="0" style="width:480px;max-width:92%;background:#FFFFFF;border:1px solid ${BORDER};border-radius:12px;overflow:hidden;">
            <tr>
              <td style="padding:32px 32px 8px 32px;">
                <h1 style="margin:0;font-size:24px;line-height:1.2;letter-spacing:-0.01em;color:${INK};font-weight:500;">${escapeHtml(content.heading)}</h1>
                ${content.blocks.map(blockHtml).join('\n                ')}
              </td>
            </tr>
            ${cta}
            <tr><td style="padding:16px 32px 28px 32px;">${footnote}</td></tr>
          </table>
          <div style="margin-top:18px;font-size:12px;color:${MUTED};">UIUXskills · <a href="https://uiuxskills.com" style="color:${LINK};">uiuxskills.com</a></div>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

export function renderEmailText(content: EmailContent): string {
  const lines: string[] = [content.heading, ''];
  for (const block of content.blocks) {
    if (block.kind === 'paragraph') lines.push(block.text, '');
    else if (block.kind === 'quote') lines.push(...block.text.split('\n').map((l) => `> ${l}`), '');
    else {
      for (const item of block.items) {
        lines.push(`- ${item.label}${item.href ? ` (${item.href})` : ''}`);
        if (item.detail) lines.push(`  ${item.detail}`);
      }
      lines.push('');
    }
  }
  if (content.cta) lines.push(`${content.cta.label}: ${content.cta.href}`, '');
  if (content.footnote) lines.push(content.footnote, '');
  lines.push('UIUXskills · uiuxskills.com');
  return lines.join('\n');
}
