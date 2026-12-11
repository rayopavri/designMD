/**
 * Migration runner.
 *
 * Order of operations:
 *   1. Run 0000_init.sql  — extensions + validation functions
 *      (CHECK constraints in the Drizzle schema reference these)
 *   2. Run Drizzle migrations — creates all tables, enums, indexes
 *   3. Run 9999_triggers_and_seed.sql — triggers + category seed
 *
 * Safety:
 *   - Phases 1 and 3 each run in a transaction: a failure part-way rolls the
 *     phase back instead of leaving half-applied functions or triggers. Drizzle
 *     applies phase 2 in its own transaction.
 *   - Two runs at once (two terminals, CI and a person) queue instead of
 *     interleaving: each phase transaction takes a transaction-scoped advisory
 *     lock, and on a direct connection the whole run also holds a session lock.
 *     The session lock is skipped on the PgBouncer transaction pooler (:6543),
 *     where a session lock could stay behind on a pooled server connection.
 *   - MIGRATE_SSL=disable connects without TLS (local throwaway databases only).
 */
import { config } from 'dotenv';
config({ path: '.env.local' });

import { readFileSync } from 'fs';
import { join } from 'path';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error('✗ DATABASE_URL not set');
  process.exit(1);
}

const MIGRATIONS_DIR = join(process.cwd(), 'src/lib/db/migrations');
// Arbitrary constant shared by every migration run.
const MIGRATION_LOCK_ID = 727_001;

async function main() {
  const ssl = process.env.MIGRATE_SSL === 'disable' ? false : 'require';
  // max: 1 keeps every statement on one connection, which the session-level
  // advisory lock below relies on.
  const client = postgres(DATABASE_URL!, { max: 1, ssl, onnotice: () => {} });

  const sessionLock = !DATABASE_URL!.includes(':6543');
  const lockedPhase = (sqlText: string) =>
    client.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(${MIGRATION_LOCK_ID})`;
      await tx.unsafe(sqlText);
    });

  try {
    if (sessionLock) {
      console.log('→ Waiting for the migration lock...');
      await client`SELECT pg_advisory_lock(${MIGRATION_LOCK_ID})`;
    }

    // ── 1. Run 0000_init.sql ──
    console.log('→ Running 0000_init.sql (extensions + validation fns)...');
    const initSql = readFileSync(join(MIGRATIONS_DIR, '0000_init.sql'), 'utf8');
    await lockedPhase(initSql);
    console.log('  ✓ init done');

    // ── 2. Run Drizzle migrations ──
    console.log('→ Running Drizzle migrations (tables, enums, indexes)...');
    const db = drizzle(client);
    await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
    console.log('  ✓ Drizzle migrations done');

    // ── 3. Run 9999_triggers_and_seed.sql ──
    console.log('→ Running 9999_triggers_and_seed.sql (triggers + seed)...');
    const triggersSql = readFileSync(
      join(MIGRATIONS_DIR, '9999_triggers_and_seed.sql'),
      'utf8',
    );
    await lockedPhase(triggersSql);
    console.log('  ✓ triggers + seed done');

    console.log('\n✓ All migrations applied successfully');
  } finally {
    // Ending the session releases the lock too; unlocking first is tidier.
    if (sessionLock) await client`SELECT pg_advisory_unlock(${MIGRATION_LOCK_ID})`.catch(() => {});
    await client.end();
  }
}

main().catch((e) => {
  console.error('\n✗ Migration failed:', e.message);
  console.error(e);
  process.exit(1);
});
