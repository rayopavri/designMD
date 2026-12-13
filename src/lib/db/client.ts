import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';
import { env } from '@/lib/env';

const isLocalDb =
  env.DATABASE_URL.includes('localhost') || env.DATABASE_URL.includes('127.0.0.1');

// `max_pipeline` is a real postgres-js option (src/index.js) that its type
// definitions leave out, hence the widened type.
const options: postgres.Options<Record<string, never>> & { max_pipeline: number } = {
  max: env.NODE_ENV === 'production' ? 10 : 5,
  idle_timeout: 20,
  // Cap how long postgres-js will wait for a fresh TCP+TLS connection
  // before rejecting. On Vercel cold-starts to Supabase's PgBouncer, an
  // unbounded connect can wedge a worker through its maxDuration ceiling
  // and SIGKILL it before failJob() runs, stranding generation_jobs rows
  // in `running` forever. 10s is generous for a healthy connect (<1s
  // typical) while still letting watchdogs fire within Vercel's 60s.
  connect_timeout: 10,
  // PgBouncer transaction-pool mode (Supabase pooler on port 6543) does not
  // support prepared statements — disable them to avoid runtime errors.
  prepare: !env.DATABASE_URL.includes(':6543'),
  // One query at a time per connection. By default postgres-js sends up to
  // 100 queries down a busy connection without waiting for the previous
  // answers (pipelining) once every connection is in use. Supabase's
  // transaction pooler stops answering such a connection (supabase/supavisor
  // #1239), and with no reply the request waits out the 300s function limit.
  // /admin/users runs ~14 queries at once and hung this way, taking the
  // instance's pool with it; it hung again with 1 (two in flight).
  //
  // 0 needs patches/postgres@3.4.9.patch: unpatched postgres-js only reserves
  // a connection for sql.begin() (db.transaction) when the BEGIN fits under
  // this limit, so with 0 every transaction failed with UNSAFE_TRANSACTION and
  // left the connection inside an open transaction whose later writes were
  // rolled back (2026-12-13 incident). Re-check that patch when upgrading
  // postgres; `pnpm db:check` fails without it.
  max_pipeline: 0,
  // Supabase requires TLS; skip for local.
  ssl: isLocalDb ? undefined : 'require',
};

const client = postgres(env.DATABASE_URL, options);

export const db = drizzle(client, { schema });
export type DB = typeof db;
