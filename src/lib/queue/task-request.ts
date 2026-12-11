/**
 * Shared start of every internal worker route: check the caller (QStash
 * signature in production, internal token in development), then validate the
 * payload. Returns either the payload or the response to send back.
 */
import { NextResponse } from 'next/server';
import type { z } from 'zod';
import { assertTaskAuth } from './index';
import { safeGenerationErrorDetail } from '@/lib/auth/job-access';

export type TaskRequest<T> = { ok: true; payload: T } | { ok: false; response: Response };

export async function readTaskRequest<S extends z.ZodTypeAny>(
  req: Request,
  tag: string,
  schema: S,
): Promise<TaskRequest<z.infer<S>>> {
  let raw: unknown;
  try {
    raw = await assertTaskAuth(req);
  } catch (err) {
    if (err instanceof Response) return { ok: false, response: err };
    console.error(`[task:${tag}] task authentication failed:`, safeGenerationErrorDetail(err));
    return { ok: false, response: NextResponse.json({ error: 'internal_worker_failed' }, { status: 500 }) };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, response: NextResponse.json({ error: 'invalid_payload' }, { status: 400 }) };
  }
  return { ok: true, payload: parsed.data };
}
