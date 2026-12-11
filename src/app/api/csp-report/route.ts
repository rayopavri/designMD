/**
 * Receives Content-Security-Policy violation reports (the `report-uri` in
 * next.config.ts) and writes one short log line each, so a blocked script or
 * frame shows up in Vercel's logs before CSP_ENFORCE is switched on.
 *
 * Anyone can post here, so the body is size-capped, only a few fields are
 * logged, and each server instance logs at most LOG_LIMIT reports a minute.
 */
import { summarizeCspReport } from '@/lib/security/csp-report';

const MAX_BODY_BYTES = 16 * 1024;
const LOG_LIMIT = 30;
let windowStart = 0;
let loggedThisWindow = 0;

export async function POST(req: Request): Promise<Response> {
  const text = await req.text().catch(() => '');
  if (text.length > 0 && text.length <= MAX_BODY_BYTES) {
    const now = Date.now();
    if (now - windowStart > 60_000) {
      windowStart = now;
      loggedThisWindow = 0;
    }
    if (loggedThisWindow < LOG_LIMIT) {
      for (const line of summarizeCspReport(text)) {
        if (loggedThisWindow >= LOG_LIMIT) break;
        loggedThisWindow += 1;
        console.warn(`[csp-report] ${line}`);
      }
    }
  }
  return new Response(null, { status: 204 });
}
