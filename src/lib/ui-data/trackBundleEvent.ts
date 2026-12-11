/**
 * Fire-and-forget usage tracking for the admin dashboard. `keepalive` lets
 * the request finish even if the user navigates away right after.
 */
export function trackBundleEvent(slug: string, kind: "download" | "copy"): void {
  if (!slug) return;
  fetch(`/api/bundles/${encodeURIComponent(slug)}/track`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind }),
    keepalive: true,
  }).catch(() => undefined);
}
