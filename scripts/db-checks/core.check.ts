/**
 * Database integration checks: account deletion, active-run lookup, hard
 * delete, and the "stop writing once a run ended" guard, against a real
 * Postgres with every migration applied.
 *
 * Run against a THROWAWAY database only: it inserts and deletes rows.
 *   DATABASE_URL=postgresql://postgres@localhost:5432/scratch MIGRATE_SSL=disable pnpm db:migrate
 *   DATABASE_URL=postgresql://postgres@localhost:5432/scratch pnpm db:check
 * CI runs both on every push (.github/workflows/ci.yml).
 */
import assert from 'node:assert/strict';
import { sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { deleteAccountData } from '@/lib/auth/delete-account';
import { activeRunForBundle } from '@/lib/generator/active-run';
import { archiveEmptyDraftsOfFailedRuns } from '@/lib/generator/empty-drafts';
import { listUserBundles } from '@/lib/db/queries/bundles';
import { bundlesWithLiveRun, hardDeleteBundles } from '@/lib/db/queries/hard-delete';
import { failGenerationJob, RunNotLiveError, setJobStep } from '@/lib/generator/job-steps';

const q = async <T = Record<string, unknown>>(s: ReturnType<typeof sql>) => (await db.execute(s)) as unknown as T[];

async function main() {
  const [u] = await q<{ id: string }>(sql`INSERT INTO users (firebase_uid, auth_provider, email) VALUES ('fb-1', 'google', 'a@example.com') RETURNING id`);
  const [other] = await q<{ id: string }>(sql`INSERT INTO users (firebase_uid, auth_provider, email) VALUES ('fb-2', 'google', 'b@example.com') RETURNING id`);
  const mk = async (slug: string, status: string, by: string | null, md: string | null) =>
    (await q<{ id: string }>(sql`INSERT INTO bundles (slug, title, description, companion_prompt, status, created_by, design_md)
      VALUES (${slug}, ${slug}, 'd', 'p', ${status}::bundle_status, ${by}, ${md}) RETURNING id`))[0].id;
  const priv = await mk('acme-draft-aaaaaaaaaa', 'personal', u.id, '# md');
  const pub = await mk('acme', 'published', u.id, '# md');
  const othersPub = await mk('other', 'published', other.id, '# md');
  await q(sql`INSERT INTO bundle_votes (bundle_id, user_id, worked) VALUES (${othersPub}, ${u.id}, true)`);
  await q(sql`INSERT INTO user_favorites (user_id, bundle_id) VALUES (${u.id}, ${othersPub})`);
  await q(sql`INSERT INTO generation_jobs (url, status, user_id, result_bundle_id) VALUES ('https://acme.com', 'completed', ${u.id}, ${priv})`);
  await q(sql`UPDATE bundles SET reviewed_by = ${u.id} WHERE id = ${othersPub}`);

  // ── Active run: first run (result_bundle_id) counts, stale one does not ──
  const empty = await mk('new-draft-bbbbbbbbbb', 'personal', other.id, null);
  const [job] = await q<{ id: string }>(sql`INSERT INTO generation_jobs (url, status, user_id, result_bundle_id) VALUES ('https://new.com', 'running', ${other.id}, ${empty}) RETURNING id`);
  const live = await activeRunForBundle(empty);
  assert.equal(live?.id, job.id);
  assert.equal(live?.isFirstRun, true);
  const listed = (await listUserBundles(other.id)).find((b) => b.id === empty);
  assert.equal(listed?.activeRunJobId, job.id, 'account list sees the first run');
  assert.equal(listed?.hasDesignMd, false);
  const stale = await mk('stale-draft-cccccccccc', 'personal', other.id, null);
  await q(sql`INSERT INTO generation_jobs (url, status, user_id, result_bundle_id, updated_at) VALUES ('https://stale.com', 'running', ${other.id}, ${stale}, now() - interval '20 minutes')`);
  assert.equal(await activeRunForBundle(stale), null, 'stale run ignored');

  // ── Empty draft of a failed first run is swept ──
  await q(sql`UPDATE generation_jobs SET status = 'failed' WHERE id = ${job.id}`);
  assert.ok((await archiveEmptyDraftsOfFailedRuns()) >= 1);
  const [{ status: emptyStatus }] = await q<{ status: string }>(sql`SELECT status FROM bundles WHERE id = ${empty}`);
  assert.equal(emptyStatus, 'archived');

  // ── Delete account ──
  const [{ vote_count: before }] = await q<{ vote_count: number }>(sql`SELECT vote_count FROM bundles WHERE id = ${othersPub}`);
  assert.equal(Number(before), 1);
  const removed = await deleteAccountData(u.id);
  assert.deepEqual(removed.deletedDrafts.map((d) => d.id), [priv], 'private draft reported deleted');
  assert.deepEqual(removed.anonymisedSlugs, ['acme']);
  assert.equal((await q(sql`SELECT 1 FROM users WHERE id = ${u.id}`)).length, 0, 'user gone');
  const rows = await q<{ id: string; status: string; created_by: string | null; reviewed_by: string | null; vote_count: number }>(
    sql`SELECT id, status, created_by, reviewed_by, vote_count FROM bundles WHERE id IN (${priv}, ${pub}, ${othersPub})`,
  );
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(by[priv], undefined, 'private draft deleted for real');
  assert.equal(by[pub].status, 'published', 'published stays');
  assert.equal(by[pub].created_by, null, 'published anonymised');
  assert.equal(by[othersPub].reviewed_by, null);
  assert.equal(Number(by[othersPub].vote_count), 0, 'vote removed and count updated');
  assert.equal((await q(sql`SELECT 1 FROM user_favorites WHERE user_id = ${u.id}`)).length, 0);
  assert.equal((await q(sql`SELECT 1 FROM generation_jobs WHERE user_id = ${u.id}`)).length, 0);
  assert.equal((await q(sql`SELECT 1 FROM users WHERE id = ${other.id}`)).length, 1, 'other user untouched');
  // ── Worker writes stop once the run has ended ──
  const target = await mk('t-draft-dddddddddd', 'personal', other.id, null);
  const [j2] = await q<{ id: string }>(sql`INSERT INTO generation_jobs (url, status, user_id) VALUES ('https://t.com', 'running', ${other.id}) RETURNING id`);
  await setJobStep('check', j2.id, 'scraping');
  await q(sql`UPDATE generation_jobs SET status = 'failed', error_step = 'cancelled' WHERE id = ${j2.id}`);
  await assert.rejects(setJobStep('check', j2.id, 'extracting'), (e: Error) => e.name === 'RunNotLiveError');
  await failGenerationJob({ tag: 'check', jobId: j2.id, step: 'extracting', err: new RunNotLiveError(j2.id) });
  const [after] = await q<{ status: string; error_step: string; current_step: string }>(sql`SELECT status, error_step, current_step FROM generation_jobs WHERE id = ${j2.id}`);
  assert.equal(after.status, 'failed');
  assert.equal(after.error_step, 'cancelled', 'cancel record kept');
  assert.equal(after.current_step, 'scraping', 'no step written after cancel');

  // ── Hard delete: refused while live, then clears references ──
  const [j3] = await q<{ id: string }>(sql`INSERT INTO generation_jobs (url, status, user_id, target_bundle_id) VALUES ('https://t.com', 'running', ${other.id}, ${target}) RETURNING id`);
  assert.ok((await bundlesWithLiveRun([target, othersPub])).has(target));
  await q(sql`UPDATE generation_jobs SET status = 'completed' WHERE id = ${j3.id}`);
  assert.equal((await bundlesWithLiveRun([target])).size, 0);
  const del = await hardDeleteBundles([target, othersPub]);
  assert.equal(del.length, 2);
  const [{ target_bundle_id }] = await q<{ target_bundle_id: string | null }>(sql`SELECT target_bundle_id FROM generation_jobs WHERE id = ${j3.id}`);
  assert.equal(target_bundle_id, null, 'job reference cleared');
  console.log('ALL DB CHECKS PASSED');
  process.exit(0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
