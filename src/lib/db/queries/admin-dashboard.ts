/**
 * Admin dashboard: every account with the design skills it generated, and
 * per-skill downloads, copies and likes (favorites). Editor-only — callers
 * must check `isEditor` before calling.
 */
import 'server-only';
import { and, asc, count, desc, gte, inArray, isNull, lt, sql, type SQL, type AnyColumn } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { bundleVotes, bundles, userFavorites, users } from '@/lib/db/schema';
import { isWithin, type DateRange } from '@/lib/admin/date-range';

export interface AdminBundleRow {
  id: string;
  slug: string;
  title: string;
  status: string;
  sourceDomain: string | null;
  downloadCount: number;
  copyCount: number;
  likeCount: number;
  /** "Did this work?" votes: total, and how many said it worked. */
  voteCount: number;
  workedVoteCount: number;
  createdAt: string;
}

export interface Totals {
  bundles: number;
  downloads: number;
  copies: number;
  likes: number;
  votes: number;
  workedVotes: number;
}

const EMPTY_TOTALS: Totals = { bundles: 0, downloads: 0, copies: 0, likes: 0, votes: 0, workedVotes: 0 };

export interface AdminUserRow {
  id: string | null;
  displayName: string;
  email: string | null;
  isEditor: boolean;
  createdAt: string | null;
  lastSeenAt: string | null;
  bundles: AdminBundleRow[];
  totals: Totals;
}

export interface AdminDashboardData {
  users: AdminUserRow[];
  /** users: accounts listed; signUps: accounts created in the range. */
  totals: Totals & { users: number; signUps: number };
}

function sumTotals(rows: AdminBundleRow[]): Totals {
  return rows.reduce(
    (t, b) => ({
      bundles: t.bundles + 1,
      downloads: t.downloads + b.downloadCount,
      copies: t.copies + b.copyCount,
      likes: t.likes + b.likeCount,
      votes: t.votes + b.voteCount,
      workedVotes: t.workedVotes + b.workedVoteCount,
    }),
    EMPTY_TOTALS,
  );
}

/** created_at conditions for a range; undefined when the range is open. */
function inRange(column: AnyColumn, range: DateRange): SQL | undefined {
  return and(
    range.start ? gte(column, range.start) : undefined,
    range.end ? lt(column, range.end) : undefined,
  );
}

/**
 * With a range: designs generated in it, and likes and votes made in it.
 * Downloads and copies are lifetime counters (no dates are stored), so they
 * stay all-time for the designs shown. Accounts are listed when they joined
 * in the range or generated a design in it.
 */
export async function getAdminDashboard(range: DateRange): Promise<AdminDashboardData> {
  const [userRows, bundleRows] = await Promise.all([
    db
      .select({
        id: users.id,
        displayName: users.displayName,
        email: users.email,
        isEditor: users.isEditor,
        createdAt: users.createdAt,
        lastSeenAt: users.lastSeenAt,
      })
      .from(users)
      .where(isNull(users.deletedAt))
      .orderBy(asc(users.createdAt)),
    db
      .select({
        id: bundles.id,
        slug: bundles.slug,
        title: bundles.title,
        status: bundles.status,
        sourceDomain: bundles.sourceDomain,
        downloadCount: bundles.downloadCount,
        copyCount: bundles.copyCount,
        createdBy: bundles.createdBy,
        createdAt: bundles.createdAt,
      })
      .from(bundles)
      .where(inRange(bundles.createdAt, range))
      .orderBy(desc(bundles.createdAt)),
  ]);

  const ids = bundleRows.map((b) => b.id);
  const [likeRows, voteRows] = ids.length
    ? await Promise.all([
        db
          .select({ bundleId: userFavorites.bundleId, n: count() })
          .from(userFavorites)
          .where(and(inArray(userFavorites.bundleId, ids), inRange(userFavorites.createdAt, range)))
          .groupBy(userFavorites.bundleId),
        db
          .select({
            bundleId: bundleVotes.bundleId,
            n: count(),
            worked: sql<number>`count(*) filter (where ${bundleVotes.worked})`.mapWith(Number),
          })
          .from(bundleVotes)
          .where(and(inArray(bundleVotes.bundleId, ids), inRange(bundleVotes.createdAt, range)))
          .groupBy(bundleVotes.bundleId),
      ])
    : [[], []];
  const likes = new Map(likeRows.map((r) => [r.bundleId, Number(r.n)]));
  const votes = new Map(voteRows.map((r) => [r.bundleId, { n: Number(r.n), worked: r.worked }]));

  const byOwner = new Map<string | null, AdminBundleRow[]>();
  for (const b of bundleRows) {
    const list = byOwner.get(b.createdBy) ?? [];
    list.push({
      id: b.id,
      slug: b.slug,
      title: b.title,
      status: b.status,
      sourceDomain: b.sourceDomain,
      downloadCount: b.downloadCount,
      copyCount: b.copyCount,
      likeCount: likes.get(b.id) ?? 0,
      voteCount: votes.get(b.id)?.n ?? 0,
      workedVoteCount: votes.get(b.id)?.worked ?? 0,
      createdAt: b.createdAt.toISOString(),
    });
    byOwner.set(b.createdBy, list);
  }

  const result: AdminUserRow[] = userRows
    .filter((u) => isWithin(u.createdAt, range) || byOwner.has(u.id))
    .map((u) => {
      const owned = byOwner.get(u.id) ?? [];
      return {
        id: u.id,
        displayName: u.displayName ?? u.email.split('@')[0] ?? 'Designer',
        email: u.email,
        isEditor: u.isEditor,
        createdAt: u.createdAt.toISOString(),
        lastSeenAt: u.lastSeenAt.toISOString(),
        bundles: owned,
        totals: sumTotals(owned),
      };
    });
  const listedUsers = result.length;

  // Anonymous generations (created_by is null) and any bundles whose owner
  // account was deleted, grouped under one pseudo-row.
  const known = new Set(userRows.map((u) => u.id));
  const orphaned = [...byOwner.entries()]
    .filter(([owner]) => owner === null || !known.has(owner))
    .flatMap(([, list]) => list);
  if (orphaned.length > 0) {
    result.push({
      id: null,
      displayName: 'Signed-out visitors',
      email: null,
      isEditor: false,
      createdAt: null,
      lastSeenAt: null,
      bundles: orphaned,
      totals: sumTotals(orphaned),
    });
  }

  const all = sumTotals(result.flatMap((u) => u.bundles));
  const signUps = userRows.filter((u) => isWithin(u.createdAt, range)).length;

  return { users: result, totals: { users: listedUsers, signUps, ...all } };
}
