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
import { invalidateSearchIndex } from '@/lib/search';

export async function revalidateBundlePages(bundleId: string): Promise<void> {
  try {
    const [row] = await db
      .select({ slug: bundles.slug, status: bundles.status })
      .from(bundles)
      .where(eq(bundles.id, bundleId))
      .limit(1);
    if (!row) return;
    // A published design skill also shows in the library listing, the home
    // page and search (e.g. after a bulk-upload auto-publish or a re-run).
    if (row.status === 'published') {
      refreshAfterBundleChange([row.slug]);
      return;
    }
    revalidatePath(`/library/${row.slug}`);
    revalidatePath(`/library/${row.slug}/raw`);
  } catch (err) {
    console.warn('[revalidate-bundle] could not refresh cached pages:', safeDiagnosticErrorDetail(err));
  }
}

/**
 * After an editor or owner changes a design skill's status or content: drop
 * its cached pages (every slug it had, e.g. before and after publish), the
 * library listing and the home page, and the search index. Without this an
 * archived or deleted design skill stayed visible at its address for up to
 * 5 minutes, and its raw DESIGN.md for up to an hour.
 */
export function refreshAfterBundleChange(slugs: Array<string | null | undefined>): void {
  try {
    for (const slug of new Set(slugs.filter((s): s is string => Boolean(s)))) {
      revalidatePath(`/library/${slug}`);
      revalidatePath(`/library/${slug}/raw`);
    }
    revalidatePath('/library');
    revalidatePath('/');
  } catch (err) {
    console.warn('[revalidate-bundle] could not refresh cached pages:', safeDiagnosticErrorDetail(err));
  }
  invalidateSearchIndex();
}
