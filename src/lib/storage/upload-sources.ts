/**
 * Original images behind upload-mode DESIGN.md files, kept in the PRIVATE
 * `bundle-sources` bucket so an editor can re-run the skill later. Only the
 * service role can read them (no public URL). One object per skill, keyed by
 * bundle id; a re-run overwrites it and deleting the skill removes it.
 *
 * Every function returns null/void on failure and never throws, so callers on
 * the generation path stay unaffected.
 */
import { env } from '@/lib/env';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';

export const SOURCES_BUCKET = 'bundle-sources';
const TIMEOUT_MS = 15_000;
const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

function storage(): { base: string; serviceKey: string } | null {
  const base = env.SUPABASE_URL?.replace(/\/$/, '');
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  return base && serviceKey ? { base, serviceKey } : null;
}

/** Object path for a skill's original image; null for an unsupported type. */
export function sourceImagePath(bundleId: string, mimeType: string): string | null {
  const ext = EXT[mimeType];
  return ext ? `${bundleId}.${ext}` : null;
}

/** Stores the original upload; returns its object path or null. */
export async function storeUploadSource(input: {
  bundleId: string;
  imageBase64: string;
  mimeType: string;
}): Promise<string | null> {
  const s = storage();
  const path = sourceImagePath(input.bundleId, input.mimeType);
  if (!s || !path) return null;
  try {
    const bytes = Buffer.from(input.imageBase64, 'base64');
    if (bytes.length === 0) return null;
    const res = await fetch(`${s.base}/storage/v1/object/${SOURCES_BUCKET}/${path}`, {
      method: 'POST',
      headers: {
        apikey: s.serviceKey,
        Authorization: `Bearer ${s.serviceKey}`,
        'Content-Type': input.mimeType,
        'x-upsert': 'true',
      },
      body: new Uint8Array(bytes),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      console.error(`[upload-sources] store failed with status ${res.status}`);
      return null;
    }
    return path;
  } catch (err) {
    console.error('[upload-sources] store failed:', safeDiagnosticErrorDetail(err));
    return null;
  }
}

/** Reads a stored original back as base64 + mime type, or null. */
export async function loadUploadSource(path: string): Promise<{ imageBase64: string; mimeType: string } | null> {
  const s = storage();
  const mimeType = MIME[path.split('.').pop() ?? ''];
  if (!s || !mimeType) return null;
  try {
    const res = await fetch(`${s.base}/storage/v1/object/${SOURCES_BUCKET}/${encodeURI(path)}`, {
      headers: { apikey: s.serviceKey, Authorization: `Bearer ${s.serviceKey}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      console.error(`[upload-sources] load failed with status ${res.status}`);
      return null;
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    return bytes.length > 0 ? { imageBase64: bytes.toString('base64'), mimeType } : null;
  } catch (err) {
    console.error('[upload-sources] load failed:', safeDiagnosticErrorDetail(err));
    return null;
  }
}

/** Best-effort removal of the originals for deleted skills. */
export async function deleteUploadSources(bundleIds: string[]): Promise<void> {
  const s = storage();
  if (!s || bundleIds.length === 0) return;
  const prefixes = bundleIds.flatMap((id) => Object.values(EXT).map((ext) => `${id}.${ext}`));
  try {
    const res = await fetch(`${s.base}/storage/v1/object/${SOURCES_BUCKET}`, {
      method: 'DELETE',
      headers: { apikey: s.serviceKey, Authorization: `Bearer ${s.serviceKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefixes }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) console.error(`[upload-sources] delete failed with status ${res.status}`);
  } catch (err) {
    console.error('[upload-sources] delete failed:', safeDiagnosticErrorDetail(err));
  }
}
