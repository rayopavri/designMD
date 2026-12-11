/**
 * Admin dashboard: every account with the design skills it generated, and
 * per-skill downloads, copies and likes (favorites). Editor-only — callers
 * must check `isEditor` before calling.
 */
import 'server-only';
import { asc, count, desc, eq, isNull } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { bundles, userFavorites, users } from '@/lib/db/schema';

export interface AdminBundleRow {
  id: string;
  slug: string;
  title: string;
  status: string;
  sourceDomain: string | null;
  downloadCount: number;
  copyCount: number;
  likeCount: number;
  createdAt: string;
}

export interface AdminUserRow {
  id: string | null;
  displayName: string;
  email: string | null;
  isEditor: boolean;
  createdAt: string | null;
  lastSeenAt: string | null;
  bundles: AdminBundleRow[];
  totals: { bundles: number; downloads: number; copies: number; likes: number };
}

export interface AdminDashboardData {
  users: AdminUserRow[];
  totals: {
    users: number;
    bundles: number;
    downloads: number;
    copies: number;
    likes: number;
  };
}

function sumTotals(rows: AdminBundleRow[]) {
  return rows.reduce(
    (t, b) => ({
      bundles: t.bundles + 1,
      downloads: t.downloads + b.downloadCount,
      copies: t.copies + b.copyCount,
      likes: t.likes + b.likeCount,
    }),
    { bundles: 0, downloads: 0, copies: 0, likes: 0 },
  );
}

export async function getAdminDashboard(): Promise<AdminDashboardData> {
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
        likeCount: count(userFavorites.id),
      })
      .from(bundles)
      .leftJoin(userFavorites, eq(userFavorites.bundleId, bundles.id))
      .groupBy(bundles.id)
      .orderBy(desc(bundles.createdAt)),
  ]);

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
      likeCount: Number(b.likeCount),
      createdAt: b.createdAt.toISOString(),
    });
    byOwner.set(b.createdBy, list);
  }

  const result: AdminUserRow[] = userRows.map((u) => {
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

  const all = result.reduce(
    (t, u) => ({
      bundles: t.bundles + u.totals.bundles,
      downloads: t.downloads + u.totals.downloads,
      copies: t.copies + u.totals.copies,
      likes: t.likes + u.totals.likes,
    }),
    { bundles: 0, downloads: 0, copies: 0, likes: 0 },
  );

  return { users: result, totals: { users: userRows.length, ...all } };
}
