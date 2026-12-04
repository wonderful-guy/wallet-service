import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createPool, withTx, type Pool } from '../../src/server/db.js';
import { DemoFundingProvider } from '../../src/server/funding/demo.js';
import type { FundingProvider } from '../../src/server/funding/provider.js';
import { createServer } from '../../src/server/http/app.js';
import { buildRouter } from '../../src/server/http/routes.js';
import { migrate } from '../../src/server/migrate.js';
import type { Currency } from '../../src/server/money.js';
import { completeTopup, reserveTopup } from '../../src/server/services/topups.js';
import { createUser } from '../../src/server/services/users.js';

export const ADMIN_URL = process.env.DATABASE_URL ?? 'postgres://localhost:5432/postgres';

let probe: Promise<boolean> | undefined;

/**
 * True when Postgres is reachable. Without a database the DB suites are
 * skipped with a message, unless REQUIRE_DB=1 (set in CI), where a missing
 * database is an error instead of a silent skip.
 */
export function dbAvailable(): Promise<boolean> {
  probe ??= (async () => {
    const client = new pg.Client({ connectionString: ADMIN_URL, connectionTimeoutMillis: 2000 });
    try {
      await client.connect();
      await client.query('SELECT 1');
      return true;
    } catch (err) {
      if (process.env.REQUIRE_DB === '1') throw new Error(`REQUIRE_DB=1 but Postgres is not reachable: ${(err as Error).message}`);
      console.warn(`[skip] Postgres not reachable at ${ADMIN_URL}, skipping database tests. Set DATABASE_URL to run them.`);
      return false;
    } finally {
      await client.end().catch(() => undefined);
    }
  })();
  return probe;
}

export interface TestDb {
  pool: Pool;
  name: string;
  drop(): Promise<void>;
}

/** Creates a throwaway database with a random name and runs the migrations. */
export async function createTestDb(poolSize = 30): Promise<TestDb> {
  const name = `wallet_test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();

  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  const pool = createPool(url.toString(), poolSize);
  await migrate(pool);
  return {
    pool,
    name,
    async drop() {
      await pool.end();
      const c = new pg.Client({ connectionString: ADMIN_URL });
      await c.connect();
      // WITH (FORCE) needs Postgres 13+.
      await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await c.end();
    },
  };
}

let seq = 0;
export async function makeUser(pool: Pool, prefix = 'user'): Promise<string> {
  const handle = `${prefix}_${process.pid % 1000}_${++seq}`.toLowerCase().slice(0, 32);
  return (await withTx(pool, (c) => createUser(c, handle, `Test ${handle}`))).id;
}

/** Puts money in a wallet through the real top-up path. */
export async function fund(pool: Pool, userId: string, currency: Currency, amount: number): Promise<void> {
  const funding = new DemoFundingProvider();
  const pending = await withTx(pool, (c) => reserveTopup(c, userId, { currency, amount, provider: 'demo' }));
  const outcome = await funding.charge({ amount, currency, paymentMethod: 'pm_demo_visa', idempotencyKey: pending.id, description: 't' });
  await withTx(pool, (c) => completeTopup(c, pending.id, outcome));
}

export async function available(pool: Pool, userId: string, currency: Currency): Promise<number> {
  const { rows } = await pool.query<{ balance: number }>(
    `SELECT balance FROM accounts WHERE user_id = $1 AND currency = $2 AND kind = 'wallet'`,
    [userId, currency],
  );
  return rows[0]!.balance;
}

export interface TestServer {
  url: string;
  close(): Promise<void>;
  post(path: string, body: unknown, opts?: { user?: string; key?: string | null }): Promise<{ status: number; body: any; headers: Headers }>;
  get(path: string, opts?: { user?: string }): Promise<{ status: number; body: any }>;
}

export async function startServer(pool: Pool, funding: FundingProvider = new DemoFundingProvider()): Promise<TestServer> {
  const server = createServer({ pool, funding, holdDefaultTtlSeconds: 3600, onError: () => undefined }, buildRouter());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const url = `http://127.0.0.1:${port}`;
  let keySeq = 0;
  return {
    url,
    close: () => new Promise((resolve) => server.close(() => resolve())),
    async post(path, body, opts = {}) {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (opts.user) headers['x-user-id'] = opts.user;
      if (opts.key !== null) headers['idempotency-key'] = opts.key ?? `test-${Date.now()}-${++keySeq}`;
      const res = await fetch(url + path, { method: 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, body: await res.json(), headers: res.headers };
    },
    async get(path, opts = {}) {
      const res = await fetch(url + path, { headers: opts.user ? { 'x-user-id': opts.user } : {} });
      return { status: res.status, body: await res.json() };
    },
  };
}
