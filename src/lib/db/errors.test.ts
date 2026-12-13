import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { isUniqueViolation } from './errors';

// Same shape as drizzle-orm's DrizzleQueryError: the driver error is `cause`.
class WrappedQueryError extends Error {
  constructor(cause: unknown) {
    super('Failed query: insert into "bundles" ...');
    this.cause = cause;
  }
}

const pgUnique = (constraint: string) =>
  Object.assign(new Error('duplicate key value'), { code: '23505', constraint_name: constraint });

describe('isUniqueViolation', () => {
  it('sees a unique violation wrapped by the query builder (the same-website race)', () => {
    const err = new WrappedQueryError(pgUnique('uq_bundles_source_active'));
    assert.equal(isUniqueViolation(err), true);
    assert.equal(isUniqueViolation(err, 'uq_bundles_source_active'), true);
    assert.equal(isUniqueViolation(err, 'users_email_unique'), false);
  });

  it('reads the constraint name from node-postgres errors (`constraint`)', () => {
    const nodePg = Object.assign(new Error('duplicate key value'), { code: '23505', constraint: 'uq_bundles_source_active' });
    const err = new WrappedQueryError(nodePg);
    assert.equal(isUniqueViolation(err, 'uq_bundles_source_active'), true);
    assert.equal(isUniqueViolation(err, 'users_email_unique'), false);
  });

  it('sees an unwrapped driver error too', () => {
    assert.equal(isUniqueViolation(pgUnique('users_email_unique'), 'users_email_unique'), true);
  });

  it('ignores other database errors and non-errors', () => {
    const fk = new WrappedQueryError(Object.assign(new Error('fk'), { code: '23503' }));
    assert.equal(isUniqueViolation(fk), false);
    assert.equal(isUniqueViolation(new Error('boom')), false);
    assert.equal(isUniqueViolation(null), false);
    assert.equal(isUniqueViolation('23505'), false);
  });
});
