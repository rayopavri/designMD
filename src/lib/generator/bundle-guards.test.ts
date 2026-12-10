import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PgDialect } from 'drizzle-orm/pg-core';

import { liveBundleWhere } from './bundle-guards';

describe('liveBundleWhere (delete while a run is going)', () => {
  it('only matches the bundle while it is not archived', () => {
    const { sql, params } = new PgDialect().sqlToQuery(liveBundleWhere('b-1'));
    assert.match(sql, /"bundles"\."id" = \$1/);
    assert.match(sql, /"bundles"\."status" <> \$2/);
    assert.deepEqual(params, ['b-1', 'archived']);
  });
});
