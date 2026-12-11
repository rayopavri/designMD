"use client";

import { Analytics, type BeforeSendEvent } from "@vercel/analytics/next";

/**
 * Vercel Web Analytics: visits, visitors, top pages, referrers, countries.
 * Cookieless. Admin and sign-in callback pages are not counted, and query
 * strings and #fragments are dropped so no tokens or private IDs from the
 * URL reach the analytics.
 */
function beforeSend(event: BeforeSendEvent): BeforeSendEvent | null {
  const url = new URL(event.url);
  if (url.pathname.startsWith("/admin") || url.pathname.startsWith("/auth/")) return null;
  url.search = "";
  url.hash = "";
  return { ...event, url: url.toString() };
}

export function SiteAnalytics() {
  return <Analytics beforeSend={beforeSend} />;
}
