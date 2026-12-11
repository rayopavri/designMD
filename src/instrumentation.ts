/**
 * Next.js instrumentation hook. onRequestError runs for every unhandled server
 * error (pages, route handlers, server actions): log it, and email
 * ALERT_EMAIL at most once every 15 minutes (see lib/monitoring/error-alert).
 */
import type { Instrumentation } from 'next';

export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const message = err instanceof Error ? err.message : String(err);
  const digest =
    typeof err === 'object' && err !== null && 'digest' in err ? String((err as { digest: unknown }).digest) : undefined;
  const { sendErrorAlert, alertPath } = await import('@/lib/monitoring/error-alert');
  console.error('[onRequestError]', request.method, alertPath(request.path), context.routePath, message);
  await sendErrorAlert({
    message,
    digest,
    path: request.path,
    method: request.method,
    routePath: context.routePath,
    routeType: context.routeType,
  });
};
