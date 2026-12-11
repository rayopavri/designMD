/**
 * Minimal client for TypeSafe's System One API (the Jev model).
 *
 * Jev answers typed questions (Noul / Choice / Score / Box) about a state and
 * returns calibrated probabilities; it never generates text. We call the HTTP
 * API with fetch instead of the ESM-only @typesafe-ai/sdk so nothing new has
 * to be `require()`-loadable on Vercel (see the jose incident in AGENTS.md).
 *
 * This module reads no env: callers pass the key, so scripts can use it
 * without the app's import-time env validation.
 *
 * A failed call throws. Never treat a failure as a "no".
 */

export const JEV_ENDPOINT = 'https://api.typesafe.ai/v1/systemone';
/** Pinned: thresholds are tuned against this version. Aliases move. */
export const JEV_DEFAULT_MODEL = 'jev-1.14.0';
/** USD per input token (output tokens are free). */
export const JEV_USD_PER_INPUT_TOKEN = 0.042 / 1_000_000;

export type JevText = string | Record<string, unknown> | unknown[];

export type JevQuestion =
  | { type: 'noul'; instructions: JevText; criteria?: { true: JevText; false: JevText } }
  | { type: 'choice'; instructions: JevText; criteria: Record<string, JevText> }
  | { type: 'score'; instructions: JevText; criteria: JevText[] };

export interface JevImageAsset {
  type: 'image';
  format: 'png' | 'jpg';
  data_base64: string;
}

export interface JevRequest {
  state: unknown;
  questions: Record<string, JevQuestion>;
  /** Images keyed by an unguessable reference string used in state/questions. */
  assets?: Record<string, JevImageAsset>;
}

export type JevAnswer =
  | { type: 'noul'; noul: number }
  | { type: 'choice'; choice: string; confidence: number; probabilities: Record<string, number> }
  | { type: 'score'; score: number; confidence: number; probabilities: Record<string, number> };

export interface JevResponse {
  model: string;
  answers: Record<string, JevAnswer>;
  usage: { input_tokens: number; output_tokens: number };
}

export interface JevClientOptions {
  apiKey: string;
  model?: string;
  timeoutMs?: number;
  /** Injected for tests. */
  fetchImpl?: typeof fetch;
}

export class JevError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'JevError';
  }
}

const RETRYABLE = new Set([429, 500, 502, 503, 504]);

export function createJevClient(opts: JevClientOptions) {
  const model = opts.model ?? JEV_DEFAULT_MODEL;
  const doFetch = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 30_000;

  async function systemOne(req: JevRequest): Promise<JevResponse> {
    const hasImages = Boolean(req.assets && Object.keys(req.assets).length > 0);
    const body = JSON.stringify({ model, state: req.state, questions: req.questions, ...(hasImages ? { assets: req.assets } : {}) });
    const headers: Record<string, string> = {
      Authorization: `Bearer ${opts.apiKey}`,
      'Content-Type': 'application/json',
    };
    // Images are a beta ("danger zone") feature that must be opted into per request.
    if (hasImages) headers['TypeSafe-Danger-Zone-Images'] = 'true';

    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
      let res: Response;
      try {
        res = await doFetch(JEV_ENDPOINT, { method: 'POST', headers, body, signal: AbortSignal.timeout(timeoutMs) });
      } catch (err) {
        lastError = err;
        continue;
      }
      if (res.ok) return (await res.json()) as JevResponse;
      const text = (await res.text().catch(() => '')).slice(0, 300);
      lastError = new JevError(`Jev request failed (${res.status}): ${text}`, res.status);
      if (!RETRYABLE.has(res.status)) break;
    }
    throw lastError instanceof Error ? lastError : new JevError(String(lastError));
  }

  return { model, systemOne };
}

export type JevClient = ReturnType<typeof createJevClient>;

export function jevCostUsd(inputTokens: number): number {
  return inputTokens * JEV_USD_PER_INPUT_TOKEN;
}
