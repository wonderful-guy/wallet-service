import type { Client, Pool } from '../db.js';
import { ApiError, notFound } from '../http/errors.js';
import { lockOwnAccounts, postTransaction, systemAccountId } from '../ledger.js';
import type { ChargeResult } from '../funding/provider.js';
import type { Currency } from '../money.js';
import { enforceLimit } from './limits.js';

export interface Topup {
  id: string;
  user_id: string;
  currency: Currency;
  amount: number;
  provider: string;
  provider_ref: string | null;
  status: 'pending' | 'succeeded' | 'failed';
  failure_reason: string | null;
  ledger_transaction_id: number | null;
  created_at: string;
  updated_at: string;
}

/**
 * Step 1 of a top-up: check limits under the account lock and record a
 * pending row, so parallel top-ups count against the daily limit before
 * any card is charged.
 */
export async function reserveTopup(
  client: Client,
  userId: string,
  input: { currency: Currency; amount: number; provider: string },
): Promise<Topup> {
  await lockOwnAccounts(client, userId, input.currency);
  await enforceLimit(client, userId, input.currency, 'topup', input.amount);
  const { rows } = await client.query<Topup>(
    `INSERT INTO topups (user_id, currency, amount, provider, status) VALUES ($1, $2, $3, $4, 'pending') RETURNING *`,
    [userId, input.currency, input.amount, input.provider],
  );
  return rows[0]!;
}

/** Step 2: record the charge outcome. On success, settlement cash -> wallet. */
export async function completeTopup(client: Client, topupId: string, outcome: ChargeResult): Promise<Topup> {
  const { rows } = await client.query<Topup>('SELECT * FROM topups WHERE id = $1 FOR UPDATE', [topupId]);
  const topup = rows[0];
  if (!topup) throw notFound('Top-up');
  if (topup.status !== 'pending') throw new ApiError(409, 'topup_not_pending', `Top-up is already ${topup.status}`);

  if (outcome.status === 'failed') {
    const failed = await client.query<Topup>(
      `UPDATE topups SET status = 'failed', failure_reason = $2, provider_ref = $3, updated_at = now()
        WHERE id = $1 RETURNING *`,
      [topupId, outcome.reason, outcome.reference ?? null],
    );
    return failed.rows[0]!;
  }

  const accounts = await lockOwnAccounts(client, topup.user_id, topup.currency);
  const cash = await systemAccountId(client, 'settlement_cash', topup.currency);
  const txnId = await postTransaction(client, {
    type: 'topup',
    currency: topup.currency,
    description: `Card top-up (${topup.provider})`,
    reference: outcome.reference,
    entries: [
      { accountId: cash, direction: 'debit', amount: topup.amount },
      { accountId: accounts.wallet.id, direction: 'credit', amount: topup.amount },
    ],
  });
  const done = await client.query<Topup>(
    `UPDATE topups SET status = 'succeeded', provider_ref = $2, ledger_transaction_id = $3, updated_at = now()
      WHERE id = $1 RETURNING *`,
    [topupId, outcome.reference, txnId],
  );
  return done.rows[0]!;
}

export async function failTopup(client: Client | Pool, topupId: string, reason: string): Promise<void> {
  await client.query(
    `UPDATE topups SET status = 'failed', failure_reason = $2, updated_at = now() WHERE id = $1 AND status = 'pending'`,
    [topupId, reason],
  );
}

export async function listTopups(db: Pool | Client, userId: string, limit = 50): Promise<Topup[]> {
  return (
    await db.query<Topup>('SELECT * FROM topups WHERE user_id = $1 ORDER BY created_at DESC, id LIMIT $2', [userId, limit])
  ).rows;
}
