import { and, eq, ne, type SQL } from 'drizzle-orm';
import { bundles } from '@/lib/db/schema';

/**
 * WHERE clause for a worker writing a run's result onto its bundle. A draft
 * its owner deleted while the run was going stays deleted: the write matches
 * no row instead of moving an archived bundle back to a live status.
 */
export function liveBundleWhere(bundleId: string): SQL {
  return and(eq(bundles.id, bundleId), ne(bundles.status, 'archived')) as SQL;
}
