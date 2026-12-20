/**
 * Admin dashboard: every account, its email, the DESIGN.md files it generated,
 * and their downloads, copies and likes. Editor-only — checked here as well
 * as in the admin layout, because layouts and pages render in parallel.
 */
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth/session';
import { getAdminDashboard } from '@/lib/db/queries/admin-dashboard';
import { getActiveUsers, getGenerationHealth } from '@/lib/db/queries/admin-health';
import { getConversion, getQualityReview, getRefusals, getTrends } from '@/lib/db/queries/admin-insights';
import { UsersDashboard } from './UsersDashboard';
import { parseDateRange } from '@/lib/admin/date-range';

export const metadata: Metadata = {
  title: 'Admin dashboard',
  robots: { index: false, follow: false },
};

export default async function AdminUsersPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const user = await getCurrentUser();
  if (!user?.isEditor) notFound();
  const params = await searchParams;
  const range = parseDateRange(params.from, params.to);
  const [data, health, active, conversion, quality, refusals, trends] = await Promise.all([
    getAdminDashboard(range),
    getGenerationHealth(range),
    getActiveUsers(),
    getConversion(range),
    getQualityReview(range),
    getRefusals(range),
    getTrends(range),
  ]);
  return (
    <UsersDashboard
      data={data}
      health={health}
      active={active}
      insights={{ conversion, quality, refusals, trends }}
      from={range.from}
      to={range.to}
    />
  );
}
