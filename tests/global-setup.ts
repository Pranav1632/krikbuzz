import pg from 'pg';
import { SCHEMA_SQL } from '../server/schema';

const DEFAULT_ADMIN_URL = 'postgres://krikbuzz:krikbuzz@localhost:5433/postgres';
const DEFAULT_TEST_URL = 'postgres://krikbuzz:krikbuzz@localhost:5433/krikbuzz_test';

/**
 * Vitest global setup: recreates a dedicated test database (never the dev DB)
 * and applies the schema once before any test file runs.
 */
export default async function globalSetup(): Promise<void> {
  const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? DEFAULT_ADMIN_URL;
  const testUrl = process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_URL;
  const testDbName = decodeURIComponent(new URL(testUrl).pathname.replace(/^\//, ''));
  if (!/^[a-zA-Z0-9_]+$/.test(testDbName) || !testDbName.toLowerCase().includes('test')) {
    throw new Error(`Refusing to reset non-test database "${testDbName}".`);
  }

  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS "${testDbName}" WITH (FORCE)`);
    await admin.query(`CREATE DATABASE "${testDbName}"`);
  } finally {
    await admin.end();
  }

  const client = new pg.Client({ connectionString: testUrl });
  await client.connect();
  try {
    await client.query(SCHEMA_SQL);
  } finally {
    await client.end();
  }
}
