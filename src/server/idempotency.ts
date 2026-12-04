import { createHash } from 'node:crypto';
import { withTx, type Client, type Pool } from './db.js';
import { ApiError } from './http/errors.js';

export interface IdempotentRequest {
  /** Who sent the request. Keys are scoped per actor so users cannot collide. */
  actor: string;
  key: string;
  method: string;
  path: string;
  body: unknown;
}

export interface StoredResponse {
  status: number;
  body: unknown;
}

/**
 * Runs the final database transaction of a request and stores the response
 * in that same transaction. If the process dies before COMMIT, neither the
 * money movement nor the stored response exist, so a retry runs cleanly.
 */
export type FinalTx = (fn: (client: Client) => Promise<StoredResponse>) => Promise<StoredResponse>;

export interface IdempotencyOptions {
  /** How long an in-flight claim blocks other requests with the same key. */
  lockSeconds?: number;
}

const KEY_PATTERN = /^[\x21-\x7e]{1,255}$/;

export function validateKey(key: string | undefined): string {
  if (key === undefined || key === '') {
    throw new ApiError(400, 'idempotency_key_required', 'POST requests need an Idempotency-Key header');
  }
  if (!KEY_PATTERN.test(key)) {
    throw new ApiError(400, 'invalid_idempotency_key', 'Idempotency-Key must be 1 to 255 visible ASCII characters');
  }
  return key;
}

/** JSON with object keys sorted, so {a,b} and {b,a} hash the same. */
export function canonicalJson(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(',')}}`;
}

export function requestHash(method: string, path: string, body: unknown): string {
  return createHash('sha256').update(`${method.toUpperCase()} ${path}\n${canonicalJson(body)}`).digest('hex');
}

type Claim = { owner: true } | { owner: false; response: StoredResponse };

async function claim(pool: Pool, req: IdempotentRequest, hash: string, lockSeconds: number): Promise<Claim> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const inserted = await pool.query(
      `INSERT INTO idempotency_keys (actor, key, method, path, request_hash, status, locked_until)
       VALUES ($1, $2, $3, $4, $5, 'in_flight', now() + make_interval(secs => $6))
       ON CONFLICT (actor, key) DO NOTHING`,
      [req.actor, req.key, req.method, req.path, hash, lockSeconds],
    );
    if (inserted.rowCount === 1) return { owner: true };

    const { rows } = await pool.query<{
      method: string;
      path: string;
      request_hash: string;
      status: 'in_flight' | 'completed';
      response_status: number | null;
      response_body: unknown;
      locked: boolean;
    }>(
      `SELECT method, path, request_hash, status, response_status, response_body,
              coalesce(locked_until > now(), false) AS locked
         FROM idempotency_keys WHERE actor = $1 AND key = $2`,
      [req.actor, req.key],
    );
    const row = rows[0];
    if (!row) continue; // released between our INSERT and SELECT, try again

    if (row.method !== req.method || row.path !== req.path || row.request_hash !== hash) {
      throw new ApiError(
        422,
        'idempotency_key_reused',
        'This Idempotency-Key was already used with a different request. Use a new key for a new request.',
      );
    }
    if (row.status === 'completed') {
      return { owner: false, response: { status: row.response_status ?? 200, body: row.response_body } };
    }
    if (row.locked) {
      throw new ApiError(409, 'request_in_progress', 'A request with this Idempotency-Key is still being processed');
    }
    // The previous owner crashed or timed out without finishing. Take over.
    const taken = await pool.query(
      `UPDATE idempotency_keys SET locked_until = now() + make_interval(secs => $3)
        WHERE actor = $1 AND key = $2 AND status = 'in_flight' AND locked_until <= now()`,
      [req.actor, req.key, lockSeconds],
    );
    if (taken.rowCount === 1) return { owner: true };
    throw new ApiError(409, 'request_in_progress', 'A request with this Idempotency-Key is still being processed');
  }
  throw new ApiError(409, 'request_in_progress', 'A request with this Idempotency-Key is still being processed');
}

async function complete(db: Pool | Client, req: IdempotentRequest, response: StoredResponse): Promise<void> {
  await db.query(
    `UPDATE idempotency_keys
        SET status = 'completed', response_status = $3, response_body = $4::jsonb,
            completed_at = now(), locked_until = NULL
      WHERE actor = $1 AND key = $2 AND status = 'in_flight'`,
    [req.actor, req.key, response.status, JSON.stringify(response.body ?? null)],
  );
}

async function release(pool: Pool, req: IdempotentRequest): Promise<void> {
  await pool.query(`DELETE FROM idempotency_keys WHERE actor = $1 AND key = $2 AND status = 'in_flight'`, [
    req.actor,
    req.key,
  ]);
}

/**
 * Executes a POST at most once per (actor, key).
 *
 * - First request: claims the key, runs the handler, stores the response.
 * - Same key, same request, finished: returns the stored response.
 * - Same key while the first is still running: 409 request_in_progress.
 * - Same key, different method, path or body: 422 idempotency_key_reused.
 *
 * Business errors (402, 404, 409, 422) are stored and replayed like
 * successes. Validation errors (400) and unexpected errors (5xx) release the
 * key, because nothing happened and the client should be able to retry.
 */
export async function runIdempotent(
  pool: Pool,
  req: IdempotentRequest,
  handler: (finalTx: FinalTx) => Promise<StoredResponse>,
  options: IdempotencyOptions = {},
): Promise<StoredResponse & { replayed: boolean }> {
  const hash = requestHash(req.method, req.path, req.body);
  const claimed = await claim(pool, req, hash, options.lockSeconds ?? 60);
  if (!claimed.owner) return { ...claimed.response, replayed: true };

  let committed = false;
  const finalTx: FinalTx = (fn) =>
    withTx(pool, async (client) => {
      const response = await fn(client);
      await complete(client, req, response);
      return response;
    }).then((response) => {
      committed = true;
      return response;
    });

  try {
    const response = await handler(finalTx);
    if (!committed) await complete(pool, req, response);
    return { ...response, replayed: false };
  } catch (err) {
    if (committed) throw err;
    if (err instanceof ApiError && err.status > 400 && err.status < 500) {
      const response = { status: err.status, body: err.toBody() };
      await complete(pool, req, response);
      return { ...response, replayed: false };
    }
    await release(pool, req).catch(() => undefined);
    throw err;
  }
}

/** Deletes stored responses older than the retention window. */
export async function purgeIdempotencyKeys(pool: Pool, olderThanHours: number): Promise<number> {
  const res = await pool.query(
    `DELETE FROM idempotency_keys WHERE created_at < now() - make_interval(hours => $1) AND (status = 'completed' OR locked_until <= now())`,
    [olderThanHours],
  );
  return res.rowCount ?? 0;
}
