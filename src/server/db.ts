import pg from 'pg';

// int8 columns (balances, amounts, ids) come back as strings by default.
// Every amount we store is capped well below 2^53, so a JS number is exact.
// Refuse anything that is not, instead of silently losing precision.
pg.types.setTypeParser(pg.types.builtins.INT8, (value: string) => {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new RangeError(`int8 value ${value} is outside the safe integer range`);
  return n;
});

export type Pool = pg.Pool;
export type Client = pg.PoolClient;

export function createPool(connectionString: string, max = 10): Pool {
  return new pg.Pool({ connectionString, max, connectionTimeoutMillis: 5000 });
}

const RETRYABLE = new Set(['40001', '40P01']); // serialization failure, deadlock

/**
 * Runs fn inside BEGIN/COMMIT on one connection. Serialization failures and
 * deadlocks are retried a few times; everything else rolls back and throws.
 */
export async function withTx<T>(pool: Pool, fn: (client: Client) => Promise<T>, attempts = 3): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      if (attempt < attempts && isPgError(err) && RETRYABLE.has(err.code)) continue;
      throw err;
    } finally {
      client.release();
    }
  }
}

export interface PgError extends Error {
  code: string;
  constraint?: string;
}

export function isPgError(err: unknown): err is PgError {
  return err instanceof Error && typeof (err as { code?: unknown }).code === 'string';
}

/** Hides the password in a connection string so it is safe to print. */
export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.password) u.password = '***';
    return u.toString();
  } catch {
    return '<invalid DATABASE_URL>';
  }
}

/** A readable reason for a connection error (Node wraps dual stack failures in AggregateError). */
export function describeError(err: unknown): string {
  if (err instanceof AggregateError && err.errors.length) {
    return [...new Set(err.errors.map((e: unknown) => describeError(e)))].join('; ');
  }
  if (err instanceof Error) return err.message || (err as { code?: string }).code || err.name;
  return String(err);
}
