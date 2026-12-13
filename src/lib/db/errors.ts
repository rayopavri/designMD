/**
 * Postgres error helpers.
 *
 * Drizzle wraps driver errors in a DrizzleQueryError whose `cause` holds the
 * driver error with the SQLSTATE `code` and the constraint name (`constraint`
 * from node-postgres, `constraint_name` from postgres-js). Checking only the
 * top-level error misses every real database error, so these walk the
 * `cause` chain.
 */

interface PgErrorFields {
  code?: unknown;
  constraint?: unknown;
  constraint_name?: unknown;
}

/** The first error in the cause chain that carries a Postgres SQLSTATE code. */
function findPgError(err: unknown): PgErrorFields | null {
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth += 1) {
    const fields = current as PgErrorFields & { cause?: unknown };
    if (typeof fields.code === 'string' && /^[0-9A-Z]{5}$/.test(fields.code)) return fields;
    current = fields.cause;
  }
  return null;
}

/** Unique-constraint violation (SQLSTATE 23505), optionally on one constraint. */
export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  const pg = findPgError(err);
  if (!pg || pg.code !== '23505') return false;
  return constraint === undefined || (pg.constraint ?? pg.constraint_name) === constraint;
}
