/**
 * A live browser capture (live-capture.ts) plus one Gemini Flash-Lite call
 * that picks the frame showing the real page. Shared by the pipeline's second
 * try and the admin Re-capture, so both see a site the same way.
 */
import { captureLive } from '@/lib/ai/firecrawl';
import { pickScreenshotFrame, type ScreenshotImage } from '@/lib/ai/gemini';
import type { LiveCapture } from '@/lib/ai/live-capture';

export const FRAME_PICK_TIMEOUT_MS = 20_000;

export interface LiveScreenshot {
  capture: LiveCapture;
  /** What the picker saw: the chosen frame, or why none works. */
  shows: string;
  /** The frame that shows the page (1-based number), or null when none does. */
  chosen: { image: ScreenshotImage; frame: number } | null;
}

export async function takeLiveScreenshot(url: string, extraWaitMs = 0): Promise<LiveScreenshot> {
  const capture = await captureLive(url, extraWaitMs);
  const images: ScreenshotImage[] = capture.frames.map((bytes) => ({ bytes, mimeType: 'image/jpeg' }));
  const pick = await pickScreenshotFrame(images, FRAME_PICK_TIMEOUT_MS);
  return {
    capture,
    shows: pick.shows,
    chosen: pick.index === null ? null : { image: images[pick.index], frame: pick.index + 1 },
  };
}
