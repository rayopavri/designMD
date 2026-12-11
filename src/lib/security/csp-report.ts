/**
 * Turns a CSP violation report into short log lines. Browsers send either the
 * older `application/csp-report` shape ({"csp-report": {...}}) or the
 * Reporting API shape ([{type: "csp-violation", body: {...}}]).
 */
type Fields = Record<string, unknown>;

const clip = (v: unknown): string => (typeof v === 'string' ? v.slice(0, 200) : '');

function line(r: Fields): string | null {
  const directive = clip(r['effective-directive'] ?? r.effectiveDirective ?? r['violated-directive']);
  const blocked = clip(r['blocked-uri'] ?? r.blockedURL);
  const page = clip(r['document-uri'] ?? r.documentURL);
  if (!directive && !blocked) return null;
  // Only the page path: query strings can carry tokens.
  let path = page;
  try {
    path = new URL(page).pathname;
  } catch {
    // not a URL; keep the clipped text
  }
  return `${directive || '?'} blocked ${blocked || '?'} on ${path || '?'}`;
}

export function summarizeCspReport(text: string): string[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  const reports: Fields[] = [];
  if (Array.isArray(data)) {
    for (const entry of data) {
      const body = (entry as Fields | null)?.body;
      if (body && typeof body === 'object') reports.push(body as Fields);
    }
  } else if (data && typeof data === 'object') {
    const legacy = (data as Fields)['csp-report'];
    if (legacy && typeof legacy === 'object') reports.push(legacy as Fields);
  }
  return reports.map(line).filter((l): l is string => l !== null);
}
