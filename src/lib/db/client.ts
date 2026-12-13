import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, type PoolConfig } from 'pg';
import * as schema from './schema';
import { env } from '@/lib/env';

/*
 * Driver: node-postgres (`pg`), not postgres-js.
 *
 * The app connects through Supabase's transaction pooler (port 6543). A pg
 * client runs one query at a time and the pool hands each query (or
 * transaction) its own client, so a connection never has two queries in
 * flight. postgres-js pipelines queries down busy connections, which the
 * pooler stops answering (supabase/supavisor#1239): /admin/users hung at the
 * 300s limit, and every attempt to turn pipelining off through its
 * `max_pipeline` option broke transactions instead (2026-12-13 incident).
 * Don't move the app back to postgres-js. One-off scripts in scripts/ still
 * use it with a single connection, which never pipelines.
 *
 * Prepared statements: pg only creates named prepared statements when a query
 * is given a name, which this app never does, so the pooler's transaction mode
 * is safe without a setting.
 */

const isLocalDb =
  env.DATABASE_URL.includes('localhost') || env.DATABASE_URL.includes('127.0.0.1');

/**
 * TLS is set below, so drop any sslmode/ssl parameters from the URL: pg lets
 * them override the `ssl` option, and recent pg reads `sslmode=require` as
 * full certificate verification, which Supabase's pooler certificate fails.
 */
export function connectionStringWithoutSsl(url: string): string {
  try {
    const parsed = new URL(url);
    for (const key of ['sslmode', 'ssl', 'sslrootcert', 'sslcert', 'sslkey', 'uselibpqcompat']) {
      parsed.searchParams.delete(key);
    }
    return parsed.toString();
  } catch {
    return url;
  }
}

const config: PoolConfig = {
  connectionString: connectionStringWithoutSsl(env.DATABASE_URL),
  max: env.NODE_ENV === 'production' ? 10 : 5,
  // Close idle clients after 20s (the pooler holds a server slot for each).
  idleTimeoutMillis: 20_000,
  // Cap how long a fresh TCP+TLS connect may take. On Vercel cold-starts to
  // Supabase's pooler, an unbounded connect can wedge a worker through its
  // maxDuration ceiling and SIGKILL it before failJob() runs, stranding
  // generation_jobs rows in `running` forever. 10s is generous for a healthy
  // connect (<1s typical) while still letting watchdogs fire.
  connectionTimeoutMillis: 10_000,
  // A query the pooler never answers fails after 60s instead of holding the
  // function until its 300s limit (the way /admin/users hung on postgres-js).
  query_timeout: 60_000,
  // Supabase requires TLS; skip for local. Encrypted without verifying the
  // certificate chain, as postgres-js `ssl: 'require'` did before.
  ssl: isLocalDb ? undefined : { rejectUnauthorized: false },
};

const pool = new Pool(config);

// An idle client can be dropped by the pooler or the network. pg reports that
// as an 'error' event on the pool; with no listener Node treats it as an
// unhandled error and crashes the function. The pool replaces the client.
pool.on('error', (err) => {
  console.error('[db] idle client error:', err instanceof Error ? err.name : 'non_error_throw');
});

export const db = drizzle({ client: pool, schema });
export type DB = typeof db;

/** Rows of a raw `db.execute(sql\`...\`)` result. */
export function rowsOf<T>(result: { rows: unknown[] }): T[] {
  return result.rows as T[];
}
