/**
 * Who gets which transactional email (B-5). Callers run these inside
 * `after()` so the action's response never waits on email, and every
 * function here swallows its own failures (sendEmail logs them).
 */
import { and, eq, inArray, ne } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { bundles, users, type User } from '@/lib/db/schema';
import { env } from '@/lib/env';
import { safeDiagnosticErrorDetail } from '@/lib/security/diagnostics';
import { sendEmail } from './send';
import { bundleApprovedEmail, bundleRejectedEmail, welcomeEmail } from './templates';

function appUrl(): string {
  return env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, '');
}

/** A row older than this is never "just created", whatever its timestamps say. */
const NEW_USER_WINDOW_MS = 5 * 60 * 1000;

/**
 * True for a users row that the upsert just inserted. On insert, created_at
 * and last_seen_at both default to now(), which is the same transaction
 * timestamp; every later sign-in or visit moves last_seen_at past it. The age
 * check covers the one path that returns an old row unchanged (the
 * account-linking fallback in upsertUserFromFirebase).
 */
export function isNewlyCreatedUser(
  user: Pick<User, 'createdAt' | 'lastSeenAt'>,
  now: number = Date.now(),
): boolean {
  return (
    user.createdAt.getTime() === user.lastSeenAt.getTime() &&
    now - user.createdAt.getTime() < NEW_USER_WINDOW_MS
  );
}

export async function sendWelcomeEmail(user: Pick<User, 'email' | 'displayName'>): Promise<void> {
  if (!user.email) return;
  await sendEmail(user.email, welcomeEmail({ displayName: user.displayName, appUrl: appUrl() }), 'welcome');
}

interface ReviewedBundleOwner {
  bundleId: string;
  title: string;
  slug: string;
  ownerEmail: string;
}

/**
 * Owners of these bundles, except the editor who made the decision (nobody
 * needs an email about their own click) and bundles with no owner.
 */
async function ownersToNotify(bundleIds: string[], editorId: string): Promise<ReviewedBundleOwner[]> {
  if (bundleIds.length === 0) return [];
  return db
    .select({ bundleId: bundles.id, title: bundles.title, slug: bundles.slug, ownerEmail: users.email })
    .from(bundles)
    .innerJoin(users, eq(users.id, bundles.createdBy))
    .where(and(inArray(bundles.id, bundleIds), ne(users.id, editorId)));
}

export async function notifyBundlesReviewed(
  bundleIds: string[],
  editorId: string,
  decision: { status: 'approved' } | { status: 'rejected'; reason: string },
): Promise<void> {
  let owners: ReviewedBundleOwner[];
  try {
    owners = await ownersToNotify(bundleIds, editorId);
  } catch (err) {
    console.error('[email:review] owner lookup failed:', safeDiagnosticErrorDetail(err));
    return;
  }
  for (const owner of owners) {
    const email =
      decision.status === 'approved'
        ? bundleApprovedEmail({ title: owner.title, bundleUrl: `${appUrl()}/library/${owner.slug}` })
        : bundleRejectedEmail({ title: owner.title, reason: decision.reason, accountUrl: `${appUrl()}/account/bundles` });
    await sendEmail(owner.ownerEmail, email, decision.status === 'approved' ? 'bundle-approved' : 'bundle-rejected');
  }
}
