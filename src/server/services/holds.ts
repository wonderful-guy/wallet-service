import { withTx, type Client, type Pool } from '../db.js';
import { ApiError, badRequest, notFound } from '../http/errors.js';
import { lockOwnAccounts, postTransaction, requireAvailable, systemAccountId, type EntryInput } from '../ledger.js';
import type { Currency } from '../money.js';
import { enforceLimit } from './limits.js';

export type HoldStatus = 'authorized' | 'captured' | 'released' | 'expired';

export interface Hold {
  id: string;
  user_id: string;
  currency: Currency;
  amount: number;
  captured_amount: number;
  released_amount: number;
  merchant: string;
  status: HoldStatus;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

export interface HoldInput {
  currency: Currency;
  amount: number;
  merchant: string;
  expiresInSeconds: number;
}

/** Reserves funds like a card authorization: wallet -> holds. */
export async function authorizeHold(client: Client, userId: string, input: HoldInput): Promise<Hold> {
  const accounts = await lockOwnAccounts(client, userId, input.currency);
  await enforceLimit(client, userId, input.currency, 'hold', input.amount);
  requireAvailable(accounts, input.amount);
  await postTransaction(client, {
    type: 'hold_authorize',
    currency: input.currency,
    description: `Hold for ${input.merchant}`,
    entries: [
      { accountId: accounts.wallet.id, direction: 'debit', amount: input.amount },
      { accountId: accounts.holds.id, direction: 'credit', amount: input.amount },
    ],
  });
  const { rows } = await client.query<Hold>(
    `INSERT INTO holds (user_id, currency, amount, merchant, status, expires_at)
     VALUES ($1, $2, $3, $4, 'authorized', now() + make_interval(secs => $5)) RETURNING *`,
    [userId, input.currency, input.amount, input.merchant, input.expiresInSeconds],
  );
  return rows[0]!;
}

async function lockHold(client: Client, holdId: string, userId?: string): Promise<Hold & { expired: boolean }> {
  const { rows } = await client.query<Hold & { expired: boolean }>(
    'SELECT *, expires_at <= now() AS expired FROM holds WHERE id = $1 FOR UPDATE',
    [holdId],
  );
  const hold = rows[0];
  if (!hold || (userId && hold.user_id !== userId)) throw notFound('Hold');
  return hold;
}

/** Returns the remaining authorized amount to the wallet. */
async function releaseLocked(client: Client, hold: Hold, status: 'released' | 'expired'): Promise<Hold> {
  const accounts = await lockOwnAccounts(client, hold.user_id, hold.currency);
  const remaining = hold.amount - hold.captured_amount - hold.released_amount;
  await postTransaction(client, {
    type: 'hold_release',
    currency: hold.currency,
    description: status === 'expired' ? `Hold for ${hold.merchant} expired` : `Hold for ${hold.merchant} released`,
    reference: hold.id,
    entries: [
      { accountId: accounts.holds.id, direction: 'debit', amount: remaining },
      { accountId: accounts.wallet.id, direction: 'credit', amount: remaining },
    ],
  });
  const { rows } = await client.query<Hold>(
    `UPDATE holds SET status = $2, released_amount = released_amount + $3, updated_at = now()
      WHERE id = $1 RETURNING *`,
    [hold.id, status, remaining],
  );
  return rows[0]!;
}

export type CaptureResult = { ok: true; hold: Hold } | { ok: false; hold: Hold; reason: 'expired' };

/**
 * Captures part or all of a hold, once. The captured amount goes to the
 * merchant and any remainder goes back to the wallet in the same ledger
 * transaction, the way a card authorization settles.
 *
 * If the hold is past its expiry but the sweeper has not run yet, it is
 * expired here and the result says so. The caller commits that release.
 */
export async function captureHold(client: Client, userId: string, holdId: string, amount?: number): Promise<CaptureResult> {
  const hold = await lockHold(client, holdId, userId);
  if (hold.status !== 'authorized') {
    throw new ApiError(409, 'hold_not_authorized', `Hold is already ${hold.status}`, { status: hold.status });
  }
  if (hold.expired) return { ok: false, hold: await releaseLocked(client, hold, 'expired'), reason: 'expired' };

  const capture = amount ?? hold.amount;
  if (capture > hold.amount) {
    throw badRequest('Capture amount is larger than the authorized amount', { authorized: hold.amount, requested: capture });
  }
  const remainder = hold.amount - capture;
  const accounts = await lockOwnAccounts(client, userId, hold.currency);
  const merchant = await systemAccountId(client, 'merchant_payable', hold.currency);
  const entries: EntryInput[] = [
    { accountId: accounts.holds.id, direction: 'debit', amount: hold.amount },
    { accountId: merchant, direction: 'credit', amount: capture },
  ];
  if (remainder > 0) entries.push({ accountId: accounts.wallet.id, direction: 'credit', amount: remainder });
  await postTransaction(client, {
    type: 'hold_capture',
    currency: hold.currency,
    description: remainder > 0 ? `Settled by ${hold.merchant}, unused part returned` : `Settled by ${hold.merchant}`,
    reference: hold.id,
    entries,
  });
  const { rows } = await client.query<Hold>(
    `UPDATE holds SET status = 'captured', captured_amount = $2, released_amount = $3, updated_at = now()
      WHERE id = $1 RETURNING *`,
    [hold.id, capture, remainder],
  );
  return { ok: true, hold: rows[0]! };
}

export async function releaseHold(client: Client, userId: string, holdId: string): Promise<Hold> {
  const hold = await lockHold(client, holdId, userId);
  if (hold.status !== 'authorized') {
    throw new ApiError(409, 'hold_not_authorized', `Hold is already ${hold.status}`, { status: hold.status });
  }
  return releaseLocked(client, hold, hold.expired ? 'expired' : 'released');
}

/**
 * Releases authorized holds that are past their expiry, one hold per
 * database transaction so each one only locks a single user's accounts.
 * SKIP LOCKED lets several workers (or a worker and a capture request) run
 * at once without blocking each other or releasing a hold twice.
 */
export async function expireHolds(pool: Pool, max = 500): Promise<Hold[]> {
  const out: Hold[] = [];
  while (out.length < max) {
    const expired = await withTx(pool, async (client) => {
      const { rows } = await client.query<Hold>(
        `SELECT * FROM holds WHERE status = 'authorized' AND expires_at <= now()
          ORDER BY expires_at LIMIT 1 FOR UPDATE SKIP LOCKED`,
      );
      return rows[0] ? releaseLocked(client, rows[0], 'expired') : undefined;
    });
    if (!expired) break;
    out.push(expired);
  }
  return out;
}

export async function listHolds(db: Pool | Client, userId: string, limit = 50): Promise<Hold[]> {
  return (
    await db.query<Hold>('SELECT * FROM holds WHERE user_id = $1 ORDER BY created_at DESC, id LIMIT $2', [userId, limit])
  ).rows;
}
