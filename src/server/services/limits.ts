import type { Client, Pool } from '../db.js';
import { ApiError } from '../http/errors.js';
import type { Currency } from '../money.js';

export type LimitKind = 'topup' | 'transfer' | 'hold' | 'withdrawal';
export const LIMIT_KINDS: readonly LimitKind[] = ['topup', 'transfer', 'hold', 'withdrawal'];

export interface Limit {
  per_txn_max: number;
  daily_max: number;
}

export interface LimitStatus extends Limit {
  kind: LimitKind;
  currency: Currency;
  used_today: number;
  remaining_today: number;
}

/**
 * Pure limit check, separate from the queries so it is easy to test.
 * Returns an error code or null when the amount is allowed.
 */
export function evaluateLimit(limit: Limit, usedToday: number, amount: number): 'per_transaction' | 'daily' | null {
  if (amount > limit.per_txn_max) return 'per_transaction';
  if (usedToday + amount > limit.daily_max) return 'daily';
  return null;
}

// Usage counts everything that reserved or moved money today (UTC):
// pending top-ups count so parallel top-ups cannot slip past the daily cap,
// rejected withdrawals do not count because the money came back.
const USAGE_SQL: Record<LimitKind, string> = {
  topup: `SELECT coalesce(sum(amount), 0)::bigint AS used FROM topups
           WHERE user_id = $1 AND currency = $2 AND status <> 'failed' AND created_at >= $3`,
  transfer: `SELECT coalesce(sum(amount), 0)::bigint AS used FROM transfers
              WHERE from_user_id = $1 AND currency = $2 AND created_at >= $3`,
  hold: `SELECT coalesce(sum(amount), 0)::bigint AS used FROM holds
          WHERE user_id = $1 AND currency = $2 AND created_at >= $3`,
  withdrawal: `SELECT coalesce(sum(amount), 0)::bigint AS used FROM withdrawals
                WHERE user_id = $1 AND currency = $2 AND status <> 'rejected' AND created_at >= $3`,
};

export function startOfUtcDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

export async function effectiveLimit(db: Pool | Client, userId: string, currency: Currency, kind: LimitKind): Promise<Limit> {
  const { rows } = await db.query<Limit>(
    `SELECT per_txn_max, daily_max FROM limits
      WHERE currency = $2 AND kind = $3 AND (user_id = $1 OR user_id IS NULL)
      ORDER BY user_id NULLS LAST LIMIT 1`,
    [userId, currency, kind],
  );
  if (!rows[0]) throw new Error(`No ${kind} limit configured for ${currency}`);
  return rows[0];
}

export async function limitStatus(db: Pool | Client, userId: string, currency: Currency, kind: LimitKind): Promise<LimitStatus> {
  const limit = await effectiveLimit(db, userId, currency, kind);
  const dayStart = startOfUtcDay(new Date());
  const used = (await db.query<{ used: number }>(USAGE_SQL[kind], [userId, currency, dayStart])).rows[0]!.used;
  return { kind, currency, ...limit, used_today: used, remaining_today: Math.max(0, limit.daily_max - used) };
}

/**
 * Throws 422 limit_exceeded if the amount breaks a limit. Callers hold the
 * user's account locks, so concurrent requests for the same user and
 * currency are checked one after another and cannot both pass.
 */
export async function enforceLimit(client: Client, userId: string, currency: Currency, kind: LimitKind, amount: number): Promise<void> {
  const status = await limitStatus(client, userId, currency, kind);
  const broken = evaluateLimit(status, status.used_today, amount);
  if (broken) {
    throw new ApiError(
      422,
      'limit_exceeded',
      broken === 'per_transaction'
        ? `Amount is above the ${kind} limit per transaction`
        : `Amount would go over the daily ${kind} limit`,
      { kind, limit: broken, per_txn_max: status.per_txn_max, daily_max: status.daily_max, used_today: status.used_today },
    );
  }
}

export async function setUserLimit(
  client: Client,
  userId: string,
  currency: Currency,
  kind: LimitKind,
  limit: Limit,
): Promise<void> {
  await client.query(
    `INSERT INTO limits (user_id, currency, kind, per_txn_max, daily_max) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (user_id, currency, kind) WHERE user_id IS NOT NULL
     DO UPDATE SET per_txn_max = EXCLUDED.per_txn_max, daily_max = EXCLUDED.daily_max`,
    [userId, currency, kind, limit.per_txn_max, limit.daily_max],
  );
}
