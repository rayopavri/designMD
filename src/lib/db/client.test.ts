import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { connectionStringWithoutSsl } from './client';

describe('connectionStringWithoutSsl', () => {
  it('drops sslmode so recent pg does not demand full certificate verification', () => {
    const url = 'postgresql://postgres.ref:pw@aws-1-us-east-1.pooler.supabase.com:6543/postgres?sslmode=require';
    assert.equal(
      connectionStringWithoutSsl(url),
      'postgresql://postgres.ref:pw@aws-1-us-east-1.pooler.supabase.com:6543/postgres',
    );
  });

  it('keeps other parameters and leaves URLs without ssl parameters alone', () => {
    assert.equal(
      connectionStringWithoutSsl('postgresql://u:p@h:6543/db?ssl=true&application_name=app'),
      'postgresql://u:p@h:6543/db?application_name=app',
    );
    assert.equal(connectionStringWithoutSsl('postgresql://u:p@localhost:5432/db'), 'postgresql://u:p@localhost:5432/db');
  });
});
