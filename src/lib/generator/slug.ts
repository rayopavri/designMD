/**
 * Slug generation for new bundles.
 *
 * Drafts (anything not published) get an unguessable address:
 * "<name>-draft-<10 random chars>". "Only people with the link can open it"
 * is only true if the link can't be guessed from the brand name. A design
 * skill gets its clean "<name>" address when it is published.
 *
 * Strategy:
 *   1. Start from the brand name (or root domain if name is missing).
 *   2. Slugify to lowercase kebab-case ASCII.
 *   3. If the slug already exists in the bundles table, suffix "-2", "-3", ...
 *      until it's unique. Caller is responsible for the existence check.
 */
import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { bundles } from '@/lib/db/schema';

export function slugify(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // strip diacritics
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'bundle';
}

export async function uniqueBundleSlug(base: string): Promise<string> {
  const root = slugify(base);
  let candidate = root;
  let n = 2;
  while (true) {
    const [hit] = await db
      .select({ id: bundles.id })
      .from(bundles)
      .where(eq(bundles.slug, candidate))
      .limit(1);
    if (!hit) return candidate;
    candidate = `${root}-${n++}`;
    if (n > 99) throw new Error(`Could not find a unique slug for ${base}`);
  }
}

/** Matches the random tail of a draft address. */
export const DRAFT_SLUG_SUFFIX = /-draft-[a-z0-9]{10}$/;

const SLUG_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

function randomToken(length = 10): string {
  const bytes = randomBytes(length);
  let out = '';
  // 252 = 7 × 36: drop bytes above it so every character is equally likely.
  for (let i = 0; out.length < length; i += 1) {
    const b = i < bytes.length ? bytes[i] : randomBytes(1)[0];
    if (b < 252) out += SLUG_ALPHABET[b % 36];
  }
  return out;
}

export function isDraftSlug(slug: string): boolean {
  return DRAFT_SLUG_SUFFIX.test(slug);
}

/** The readable part of a slug, without any draft tail. */
export function slugRoot(slug: string): string {
  return slug.replace(DRAFT_SLUG_SUFFIX, '') || 'bundle';
}

/** An unguessable address for a draft (new, or taken back out of the library). */
export function draftSlug(base: string): string {
  return `${slugify(slugRoot(base)).slice(0, 48)}-draft-${randomToken()}`;
}

/**
 * The address a design skill should have once published: its draft address
 * becomes a clean, unique "<name>"; an already-clean one is kept.
 */
export async function publishedSlug(currentSlug: string): Promise<string> {
  if (!isDraftSlug(currentSlug)) return currentSlug;
  return uniqueBundleSlug(slugRoot(currentSlug));
}
