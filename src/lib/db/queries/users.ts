/**
 * User queries.
 *
 * `upsertUserFromFirebase` is invoked from the session-cookie route after
 * verifying a fresh Firebase ID token. First sign-in creates the row;
 * subsequent sign-ins refresh profile fields and `lastSeenAt`.
 */
import { eq, sql } from 'drizzle-orm';
import {
  reuseExistingUserIdentity,
} from '@/lib/auth/account-linking';
import { db } from '@/lib/db/client';
import { isUniqueViolation } from '@/lib/db/errors';
import { users, type User } from '@/lib/db/schema';

export interface FirebaseUserInput {
  firebaseUid: string;
  email: string;
  emailVerified: boolean;
  displayName: string | null;
  avatarUrl: string | null;
  authProvider: 'google' | 'email';
}

function nameFromEmail(email: string): string {
  const local = email.split('@')[0] ?? 'designer';
  const cleaned = local.replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  return cleaned.slice(0, 32) || 'Designer';
}

function isEmailUniqueViolation(err: unknown): boolean {
  return isUniqueViolation(err, 'users_email_unique');
}

export async function upsertUserFromFirebase(input: FirebaseUserInput): Promise<User> {
  const displayName = input.displayName ?? nameFromEmail(input.email);

  try {
    const [row] = await db
      .insert(users)
      .values({
        firebaseUid: input.firebaseUid,
        email: input.email,
        emailVerified: input.emailVerified,
        authProvider: input.authProvider,
        displayName,
        avatarUrl: input.avatarUrl,
      })
      .onConflictDoUpdate({
        target: users.firebaseUid,
        set: {
          email: input.email,
          emailVerified: input.emailVerified,
          displayName: sql`coalesce(${users.displayName}, ${displayName})`,
          avatarUrl: sql`coalesce(${users.avatarUrl}, ${input.avatarUrl})`,
          lastSeenAt: sql`now()`,
        },
      })
      .returning();

    if (!row) throw new Error('Failed to upsert user');
    return row;
  } catch (err) {
    // The Firebase UID is new (first sign-in with this provider) but the
    // email is already registered under a *different* UID — e.g. the user
    // signed up via magic link earlier, then hit "Continue with Google"
    // with the same address. Firebase treats these as separate identities
    // unless account linking is forced, so the `onConflictDoUpdate` above
    // (keyed on firebaseUid) can't catch it and the insert trips the
    // `email` unique constraint instead. Never transfer the existing row
    // (and its role flags) to a different Firebase identity. Firebase must
    // perform an explicit authenticated provider link so both credentials
    // resolve to the same UID before this application reuses the account.
    if (!isEmailUniqueViolation(err)) throw err;

    const [existing] = await db.select().from(users).where(eq(users.email, input.email)).limit(1);
    if (!existing) throw err;

    // The UID conflict handler above covers normal reauthentication. This
    // defensive race fallback returns the original row unchanged, preserving
    // all authorization flags rather than updating it by email.
    return reuseExistingUserIdentity(existing, {
      firebaseUid: input.firebaseUid,
      emailVerified: input.emailVerified,
    });
  }
}

/** How often a signed-in visit refreshes `lastSeenAt` (activity stats). */
export const LAST_SEEN_REFRESH_MS = 60 * 60 * 1000;

/**
 * Record that a signed-in user is using the site. Throttled to one write per
 * `LAST_SEEN_REFRESH_MS` per user (checked here and again in SQL), so
 * calling it on every session check stays cheap. Never throws.
 */
export async function touchLastSeen(user: Pick<User, 'id' | 'lastSeenAt'>, now = new Date()): Promise<void> {
  if (now.getTime() - user.lastSeenAt.getTime() < LAST_SEEN_REFRESH_MS) return;
  try {
    await db
      .update(users)
      .set({ lastSeenAt: sql`now()` })
      .where(
        sql`${users.id} = ${user.id} AND ${users.lastSeenAt} < now() - make_interval(secs => ${LAST_SEEN_REFRESH_MS / 1000})`,
      );
  } catch (err) {
    console.warn('[users] could not refresh last_seen_at:', err instanceof Error ? err.message : 'unknown error');
  }
}
