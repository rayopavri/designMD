/**
 * Server-side gate for every /admin page. The middleware only checks that a
 * session cookie exists; this checks the signed-in person is an editor.
 * Everyone else gets the normal 404, so admin pages don't reveal themselves.
 * (Every admin API route also calls requireEditor on its own.)
 */
import { notFound } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth/session';

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user?.isEditor) notFound();
  return <>{children}</>;
}
