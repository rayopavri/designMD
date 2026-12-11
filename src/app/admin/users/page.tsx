/**
 * Admin dashboard: every account, its email, the design skills it generated,
 * and their downloads, copies and likes. Editor-only — checked here as well
 * as in the admin layout, because layouts and pages render in parallel.
 */
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth/session';
import { getAdminDashboard } from '@/lib/db/queries/admin-dashboard';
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
  const data = await getAdminDashboard(range);
  return <UsersDashboard data={data} from={range.from} to={range.to} />;
}
