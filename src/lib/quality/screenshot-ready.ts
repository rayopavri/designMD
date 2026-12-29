/**
 * Gate 0: is the captured screenshot the site's real page?
 *
 * Asks Jev once, with the options in both orders (Jev leans toward the first
 * option), what the screenshot shows: the page itself, a loading or intro
 * screen, a blank screen, a notice in place of the site (unsupported browser,
 * bot check, error) or a popup covering it. The screenshot is ready when
 * either ordering gives "page" at least MIN_PAGE_PROB; a missing answer also
 * counts as ready, so a failed check never holds a good run back.
 *
 * Calibrated (scripts/calibrate-jev-screenshot.ts) on 61 captures: every bad
 * one scored "page" at most 0.27 in both orders, every real page at least
 * 0.59 in one of them.
 */
import type { JevClient, JevQuestion } from './jev-client';

export const SCREEN_KINDS = {
  page: "The website's own page with its content visible: navigation, headings, text, images or products",
  loading:
    'A loading or intro screen shown before the page appears: a spinner, progress bar, percentage counter, or only a logo or a short line on a plain background',
  blank: 'An empty or nearly empty screen: one flat colour with little or nothing on it',
  notice:
    'A message in place of the site: a browser or feature not supported notice, a security or "verify you are human" check, or an error page',
  covered: 'A popup, cookie or consent dialog or sign-up form covering most of the page',
} as const;

export type ScreenKind = keyof typeof SCREEN_KINDS;

/** The screenshot is ready when either ordering gives "page" at least this. */
export const MIN_PAGE_PROB = 0.45;

export interface ScreenshotVerdict {
  ready: boolean;
  /** The most likely kind across both orderings. Null without answers. */
  kind: ScreenKind | null;
  /** The higher of the two orderings' probabilities for "page". */
  pPage: number;
}

const QUESTION = 'What does `screenshot`, a capture of a website in a desktop browser, show?';

const reversed = <T>(o: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(o).reverse());

export function buildScreenshotQuestions(): Record<string, JevQuestion> {
  const criteria: Record<string, string> = { ...SCREEN_KINDS };
  return {
    screen: { type: 'choice', instructions: QUESTION, criteria },
    screen_rev: { type: 'choice', instructions: QUESTION, criteria: reversed(criteria) },
  };
}

type ChoiceAnswer = { type: 'choice'; choice: string; probabilities: Record<string, number> };

export function decideScreenshot(answers: Record<string, unknown>, minPage = MIN_PAGE_PROB): ScreenshotVerdict {
  const a = answers.screen as ChoiceAnswer | undefined;
  const b = answers.screen_rev as ChoiceAnswer | undefined;
  if (a?.type !== 'choice' || b?.type !== 'choice') return { ready: true, kind: null, pPage: 1 };
  const prob = (x: ChoiceAnswer, k: string) => x.probabilities?.[k] ?? (x.choice === k ? 1 : 0);
  const pPage = Math.max(prob(a, 'page'), prob(b, 'page'));
  const kinds = Object.keys(SCREEN_KINDS) as ScreenKind[];
  const kind = kinds.reduce((best, k) => (prob(a, k) + prob(b, k) > prob(a, best) + prob(b, best) ? k : best), kinds[0]);
  return { ready: pPage >= minPage, kind, pPage };
}

export async function checkScreenshot(input: {
  client: JevClient;
  screenshotJpeg: Buffer;
}): Promise<ScreenshotVerdict & { model: string; inputTokens: number; answers: Record<string, unknown> }> {
  const ref = `img-${crypto.randomUUID()}`;
  const res = await input.client.systemOne({
    state: { screenshot: ref },
    assets: { [ref]: { type: 'image', format: 'jpg', data_base64: input.screenshotJpeg.toString('base64') } },
    questions: buildScreenshotQuestions(),
  });
  return {
    ...decideScreenshot(res.answers),
    model: res.model,
    inputTokens: res.usage?.input_tokens ?? 0,
    answers: res.answers,
  };
}

const KIND_WORDS: Record<string, string> = {
  loading: 'a loading or intro screen',
  blank: 'a blank screen',
  notice: 'a notice instead of the site',
  covered: 'a popup covering the page',
};

/** One reviewer-facing line about Gate 0, for review notes. */
export function describeScreenshotCheck(c: {
  firstCapture: string | null;
  ready: boolean;
  frames?: number;
  pickedFrame?: number;
  shows?: string;
  gates?: string;
  skipped?: string;
}): string {
  const saw = KIND_WORDS[c.firstCapture ?? ''] ?? 'something other than the page';
  if (c.ready) {
    return `Screenshot: the first capture showed ${saw}; used frame ${c.pickedFrame} of ${c.frames} from a second capture${c.gates ? ` after clearing: ${c.gates}` : ''}.`;
  }
  const second = c.skipped
    ? ` No second try: ${c.skipped}.`
    : ` No frame of a second capture (${c.frames ?? 0} frames) showed the page either${c.shows ? ` (${c.shows.replace(/\.$/, '')})` : ''}.`;
  return `Screenshot: the capture shows ${saw}, not the page.${second} Not auto-published: re-capture with a longer wait or upload a screenshot in the editor, then publish.`;
}
