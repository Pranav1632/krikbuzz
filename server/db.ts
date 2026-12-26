import pg from 'pg';
import { SCHEMA_SQL } from './schema';

// Reuse a single pool across Next.js dev HMR / module reloads.
const globalForDb = globalThis as unknown as { __kbPool?: pg.Pool };

export function getPool(): pg.Pool {
  if (!globalForDb.__kbPool) {
    const connectionString =
      process.env.DATABASE_URL ?? 'postgres://krikbuzz:krikbuzz@localhost:5433/krikbuzz';
    const useSsl =
      (process.env.DATABASE_SSL ?? '').toLowerCase() === 'true' ||
      /[?&]sslmode=require\b/.test(connectionString);
    // Verify the server certificate by default. Only an explicit opt-in
    // (DATABASE_SSL_INSECURE=true) disables verification for providers with an
    // unverifiable chain; never silently accept any certificate.
    const allowInsecureSsl = (process.env.DATABASE_SSL_INSECURE ?? '').trim().toLowerCase() === 'true';
    const pool = new pg.Pool({
      connectionString,
      ssl: useSsl ? { rejectUnauthorized: !allowInsecureSsl } : undefined,
      max: Number(process.env.PG_POOL_MAX ?? 10),
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 8_000,
      application_name: 'krikbuzz-live',
    });
    pool.on('error', (err) => {
      console.error('[db] idle client error:', err.message);
    });
    globalForDb.__kbPool = pool;
  }
  return globalForDb.__kbPool;
}

export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params?: unknown[],
): Promise<pg.QueryResult<T>> {
  return getPool().query<T>(text, params as never[] | undefined);
}

/** Runs fn inside BEGIN/COMMIT, rolling back on any error. */
export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback failure on a broken connection
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function applySchema(): Promise<void> {
  await getPool().query(SCHEMA_SQL);
}

export function getPoolStats(): {
  initialized: boolean;
  totalCount: number;
  idleCount: number;
  waitingCount: number;
} {
  const pool = globalForDb.__kbPool;
  if (!pool) return { initialized: false, totalCount: 0, idleCount: 0, waitingCount: 0 };
  return {
    initialized: true,
    totalCount: pool.totalCount,
    idleCount: pool.idleCount,
    waitingCount: pool.waitingCount,
  };
}

export async function closeDb(): Promise<void> {
  if (globalForDb.__kbPool) {
    const pool = globalForDb.__kbPool;
    globalForDb.__kbPool = undefined;
    await pool.end().catch(() => undefined);
  }
}
