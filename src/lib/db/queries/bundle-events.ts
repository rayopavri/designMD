/**
 * Dated download / copy / export events. Each event also bumps the bundle's
 * lifetime counter (download_count for downloads and exports, copy_count for
 * copies), so the counters shown across the site keep working.
 */
import { eq, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { bundleEvents, bundles } from '@/lib/db/schema';

export const BUNDLE_EVENT_KINDS = ['download', 'copy', 'export'] as const;
export type BundleEventKind = (typeof BUNDLE_EVENT_KINDS)[number];

function counterUpdate(kind: BundleEventKind) {
  return kind === 'copy'
    ? { copyCount: sql`${bundles.copyCount} + 1` }
    : { downloadCount: sql`${bundles.downloadCount} + 1` };
}

/** Postgres "undefined_table": the bundle_events migration hasn't run yet. */
export function isMissingTable(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return (e?.code ?? e?.cause?.code) === '42P01';
}

/** Never throws: usage tracking must not break the action it counts. */
export async function recordBundleEvent(input: {
  bundleId: string;
  userId: string | null;
  kind: BundleEventKind;
}): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      await tx.insert(bundleEvents).values(input);
      await tx.update(bundles).set(counterUpdate(input.kind)).where(eq(bundles.id, input.bundleId));
    });
  } catch (err) {
    if (isMissingTable(err)) {
      // Before `pnpm db:migrate` adds bundle_events: still keep the counter.
      await db
        .update(bundles)
        .set(counterUpdate(input.kind))
        .where(eq(bundles.id, input.bundleId))
        .catch(() => undefined);
      return;
    }
    console.warn('[bundle-events] could not record event:', err instanceof Error ? err.message : 'unknown error');
  }
}
