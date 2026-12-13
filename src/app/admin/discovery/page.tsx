/**
 * Discovery review (P2-3): sites found on Hacker News, GitHub and Awwwards, screened by
 * the Haiku classifier, ranked for an editor to Generate or Reject. Editor-only
 * (checked here as well as in the admin layout, which renders in parallel).
 */
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth/session';
import { candidateStatus } from '@/lib/db/schema';
import {
  bundleLinksById,
  countCandidatesByStatus,
  linkApprovedCandidatesToBundles,
  listCandidatesForReview,
  listSourceStates,
} from '@/lib/db/queries/discovery';
import { normalizeUrl } from '@/lib/generator/url';
import { DiscoveryClient, type DiscoveryRow, type DiscoveryStatus, type SourceRow } from './DiscoveryClient';

export const metadata: Metadata = {
  title: 'Discovery',
  robots: { index: false, follow: false },
};

const STATUSES = candidateStatus.enumValues;

function parseStatus(value: string | string[] | undefined): DiscoveryStatus {
  const v = Array.isArray(value) ? value[0] : value;
  return (STATUSES as readonly string[]).includes(v ?? '') ? (v as DiscoveryStatus) : 'classified';
}

function feedInfo(rawContent: string | null): { title: string | null; signal: string | null; description: string | null } {
  if (!rawContent) return { title: null, signal: null, description: null };
  try {
    const raw = JSON.parse(rawContent) as Record<string, unknown>;
    const title = typeof raw.title === 'string' ? raw.title : null;
    const description = typeof raw.description === 'string' ? raw.description : null;
    const signal =
      typeof raw.points === 'number'
        ? `${raw.points} points`
        : typeof raw.stars === 'number'
          ? `${raw.stars} stars`
          : null;
    return { title, signal, description };
  } catch {
    return { title: null, signal: null, description: null };
  }
}

function safeNormalize(url: string): string | null {
  try {
    return normalizeUrl(url);
  } catch {
    return null;
  }
}

export default async function AdminDiscoveryPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const user = await getCurrentUser();
  if (!user?.isEditor) notFound();
  const status = parseStatus((await searchParams).status);

  let candidates = await listCandidatesForReview(status, 150);

  // Approved rows link to their bundle once the pipeline has written it.
  if (status === 'approved') {
    const pending = candidates
      .filter((c) => !c.promotedToBundleId)
      .map((c) => ({ candidateId: c.id, normalizedUrl: safeNormalize(c.sourceUrl) }))
      .filter((p): p is { candidateId: string; normalizedUrl: string } => p.normalizedUrl !== null);
    if (pending.length > 0) {
      await linkApprovedCandidatesToBundles(pending);
      candidates = await listCandidatesForReview(status, 150);
    }
  }

  const [counts, sources, links] = await Promise.all([
    countCandidatesByStatus(),
    listSourceStates(),
    bundleLinksById(candidates.map((c) => c.promotedToBundleId).filter((id): id is string => !!id)),
  ]);

  const rows: DiscoveryRow[] = candidates.map((c) => {
    const feed = feedInfo(c.rawContent);
    const link = c.promotedToBundleId ? links.get(c.promotedToBundleId) : undefined;
    return {
      id: c.id,
      source: c.source,
      url: c.sourceUrl,
      title: feed.title,
      description: feed.description,
      signal: feed.signal,
      authorHandle: c.authorHandle,
      authorUrl: c.authorUrl,
      license: c.license,
      discoveredAt: c.discoveredAt.toISOString(),
      compositeScore: c.compositeScore,
      contentQuality: c.contentQuality,
      specificityScore: c.specificityScore,
      isAiGenerated: c.isAiGenerated,
      suggestedCategory: c.suggestedCategory,
      suggestedStyle: c.suggestedStyle ?? [],
      notes: c.classifierNotes,
      status: c.status,
      rejectedReason: c.rejectedReason,
      bundle: link ? { slug: link.slug, status: link.status } : null,
    };
  });

  const sourceRows: SourceRow[] = sources.map((s) => ({
    source: s.source,
    lastRunAt: s.lastRunAt.toISOString(),
    lastRunStatus: s.lastRunStatus,
    itemsFound: s.itemsFound,
  }));

  return <DiscoveryClient status={status} counts={counts} rows={rows} sources={sourceRows} />;
}
