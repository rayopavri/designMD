/**
 * POST /api/admin/bundles/[slug]/screenshot
 *
 * Two modes, selected by Content-Type:
 *   application/json  { action: "recapture", wait? } — opens the source URL in a
 *                     live browser session, gets past age checks and popups,
 *                     and replaces the stored screenshot. `wait` ('standard'
 *                     | '5' | '10' | '20') adds seconds for a long intro.
 *                     `warning` is set when it may not show the page.
 *   multipart/form-data  file field           — accepts an uploaded image,
 *                     normalizes it to 1200×750 WebP, and stores it directly.
 *
 * Both modes always overwrite the existing screenshot (intentional replace).
 * Editor-only. maxDuration=300: live capture (≤ 112s),
 * frame pick (≤ 20s), then the fallback scrape (≤ 75s).
 */
import { NextResponse, type NextRequest } from 'next/server';
import { eq } from 'drizzle-orm';
import { revalidateBundlePages } from '@/lib/generator/revalidate-bundle';
import { requireEditor } from '@/lib/auth/session';
import { db } from '@/lib/db/client';
import { bundles } from '@/lib/db/schema';
import { env } from '@/lib/env';
import { scrapeScreenshot } from '@/lib/ai/firecrawl';
import { parseScreenshotWait, screenshotWaitMaxMs } from '@/lib/ai/screenshot-wait';
import { takeLiveScreenshot } from '@/lib/generator/live-screenshot';
import { captureAndStoreScreenshot, storeUploadedScreenshot } from '@/lib/storage/screenshots';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';
import { readValidatedImageUpload } from '@/lib/security/image-upload';
import {
  isMultipartFormData,
  MAX_GENERATE_MULTIPART_BYTES,
  requestExceedsContentLength,
} from '@/lib/security/request-body';

export const runtime = 'nodejs';
export const maxDuration = 300;

interface RouteContext {
  params: Promise<{ slug: string }>;
}

export async function POST(req: NextRequest, ctx: RouteContext) {
  try {
    await requireEditor();
  } catch (res) {
    if (res instanceof Response) return res;
    throw res;
  }

  const { slug } = await ctx.params;
  if (!slug || slug.length > 200) {
    return NextResponse.json({ error: 'Invalid slug' }, { status: 400 });
  }

  const contentType = req.headers.get('content-type') ?? '';
  // Check the declared multipart envelope before parsing it. File.size below
  // remains the defense for chunked requests without Content-Length.
  if (isMultipartFormData(contentType) && requestExceedsContentLength(req, MAX_GENERATE_MULTIPART_BYTES)) {
    return NextResponse.json({ error: 'payload_too_large' }, { status: 413 });
  }

  const [bundle] = await db
    .select({ id: bundles.id, sourceUrl: bundles.sourceUrl })
    .from(bundles)
    .where(eq(bundles.slug, slug))
    .limit(1);

  if (!bundle) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  // ── Upload mode ──────────────────────────────────────────────
  if (isMultipartFormData(contentType)) {
    let formData: FormData;
    try {
      formData = await req.formData();
    } catch {
      return NextResponse.json({ error: 'Invalid multipart body' }, { status: 400 });
    }

    const file = formData.get('file');
    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'Missing file field' }, { status: 400 });
    }
    const upload = await readValidatedImageUpload(file);
    if (!upload.ok) {
      const error = upload.error === 'unsupported_image_type'
        ? 'File must be a PNG, JPEG, or WebP image'
        : upload.error === 'image_too_large'
          ? 'Image must be 1 byte to 4 MB'
          : 'Invalid image data';
      return NextResponse.json({ error }, { status: 400 });
    }

    const stored = await storeBuffer(upload.input, bundle.id);
    if (!stored.url) {
      return NextResponse.json({ error: stored.error ?? 'Failed to store screenshot' }, { status: 500 });
    }
    const url = stored.url;

    await db.update(bundles).set({ previewImageUrl: url }).where(eq(bundles.id, bundle.id));
    await revalidateBundlePages(bundle.id);
    return NextResponse.json({ previewImageUrl: url });
  }

  // ── Recapture mode ───────────────────────────────────────────
  let body: { action?: string; wait?: unknown };
  try {
    body = (await req.json()) as { action?: string; wait?: unknown };
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  if (body.action !== 'recapture') {
    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  }

  if (!bundle.sourceUrl || bundle.sourceUrl.startsWith('upload://')) {
    return NextResponse.json(
      { error: 'Bundle has no scrapeable source URL' },
      { status: 422 },
    );
  }

  // A live browser session first: it clears age checks, popups and enter
  // screens, and opens sites whose loader never finishes in a scrape. The
  // plain scrape is the fallback when no session can be opened.
  const wait = parseScreenshotWait(body.wait);
  // Use a versioned key so the new URL is never cached — overwriting the same
  // {bundleId}.webp path doesn't invalidate browser/CDN caches set as immutable.
  const key = `${bundle.id}-${Date.now()}`;
  let url: string | null;
  let warning: string | undefined;
  try {
    const live = await takeLiveScreenshot(bundle.sourceUrl, wait === 'settle' ? 0 : screenshotWaitMaxMs(wait));
    const image = live.chosen?.image.bytes ?? live.capture.frames[live.capture.frames.length - 1];
    if (!live.chosen) {
      warning = `Saved, but this may not be the real page${live.shows ? ` (${live.shows.replace(/\.$/, '')})` : ''}. Try a longer wait or upload a screenshot.`;
    }
    url = await storeUploadedScreenshot({ imageBase64: Buffer.from(image).toString('base64'), key });
  } catch (liveErr) {
    console.error('[admin screenshot recapture] live capture failed:', safeDiagnosticErrorDetail(liveErr));
    try {
      url = await captureAndStoreScreenshot({ screenshotUrl: await scrapeScreenshot(bundle.sourceUrl, wait), key });
      warning = 'Saved with the basic capture, because the live browser failed. Check that it shows the real page.';
    } catch (err) {
      console.error('[admin screenshot recapture] scrape failed:', safeDiagnosticErrorDetail(err));
      return NextResponse.json({ error: 'screenshot_recapture_failed' }, { status: 502 });
    }
  }
  if (!url) {
    return NextResponse.json({ error: 'Failed to store screenshot' }, { status: 500 });
  }

  await db.update(bundles).set({ previewImageUrl: url }).where(eq(bundles.id, bundle.id));
  await revalidateBundlePages(bundle.id);
  return NextResponse.json({ previewImageUrl: url, ...(warning ? { warning } : {}) });
}

// Processes a raw image buffer: resize to 1200×750 WebP and upload to Supabase.
async function storeBuffer(input: Buffer, bundleId: string): Promise<{ url: string; error?: never } | { url?: never; error: string }> {
  const base = env.SUPABASE_URL?.replace(/\/$/, '');
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !serviceKey) return { error: 'Supabase env vars not configured' };

  try {
    const sharpMod = (await import('sharp')).default;
    const webp = await sharpMod(input)
      .resize(1200, 750, { fit: 'cover', position: 'top' })
      .webp({ quality: 80 })
      .toBuffer();

    // Versioned filename so each replacement lands at a fresh URL — the old
    // path is cached as immutable and a same-path upsert won't bust it.
    const path = `${bundleId}-${Date.now()}.webp`;
    const uploadUrl = `${base}/storage/v1/object/bundle-screenshots/${path}`;
    const up = await fetch(uploadUrl, {
      method: 'POST',
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        'Content-Type': 'image/webp',
        'x-upsert': 'true',
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
      body: new Uint8Array(webp),
      signal: AbortSignal.timeout(10_000),
    });
    if (!up.ok) {
      console.error(`[admin screenshot upload] failed with status ${up.status}`);
      return { error: 'screenshot_storage_failed' };
    }
    return { url: `${base}/storage/v1/object/public/bundle-screenshots/${path}` };
  } catch (err) {
    console.error('[admin screenshot upload] failed:', safeDiagnosticErrorDetail(err));
    return { error: 'screenshot_storage_failed' };
  }
}
