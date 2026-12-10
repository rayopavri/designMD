/**
 * Drops the cached pages of one design skill so a finished run (or re-run,
 * or companion prompt) shows up at once instead of after the page cache
 * expires. Best-effort: a failure only means the old page shows a bit longer.
 */
import { revalidatePath } from 'next/cache';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { bundles } from '@/lib/db/schema';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';

export async function revalidateBundlePages(bundleId: string): Promise<void> {
  try {
    const [row] = await db.select({ slug: bundles.slug }).from(bundles).where(eq(bundles.id, bundleId)).limit(1);
    if (!row) return;
    revalidatePath(`/library/${row.slug}`);
    revalidatePath(`/library/${row.slug}/raw`);
  } catch (err) {
    console.warn('[revalidate-bundle] could not refresh cached pages:', safeDiagnosticErrorDetail(err));
  }
}
