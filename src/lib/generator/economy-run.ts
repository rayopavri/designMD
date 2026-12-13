/**
 * Economy runs: generations started by the Awwwards backfill
 * (src/lib/discovery/awwwards-backfill.ts).
 *
 * Each backfill job's batchId is the id of the Awwwards discovery candidate
 * that started it, and the backfill marks that candidate approved with no
 * reviewing editor. An editor's Generate always records the editor, so a job
 * is an economy run only when its batchId names such a candidate.
 *
 * An economy run writes its companion with the cheapest Claude model and does
 * not pay for the enhanced-proxy retry when the site blocks bots: the run
 * fails and the site is skipped.
 *
 * Best-effort: any lookup error means a normal run, never a failed one.
 */
import { and, eq, isNull } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { discoveryCandidates } from '@/lib/db/schema';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function isEconomyRun(batchId: string | null | undefined): Promise<boolean> {
  if (!batchId || !UUID.test(batchId)) return false;
  try {
    const rows = await db
      .select({ id: discoveryCandidates.id })
      .from(discoveryCandidates)
      .where(
        and(
          eq(discoveryCandidates.id, batchId),
          eq(discoveryCandidates.source, 'awwwards'),
          eq(discoveryCandidates.status, 'approved'),
          isNull(discoveryCandidates.reviewedBy),
        ),
      )
      .limit(1);
    return rows.length > 0;
  } catch (err) {
    console.warn('[economy-run] lookup failed; running as standard:', safeDiagnosticErrorDetail(err));
    return false;
  }
}
