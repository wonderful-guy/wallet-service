import type { Client, Pool } from '../db.js';
import { ApiError, notFound } from '../http/errors.js';
import { lockUserAccounts, postTransaction, requireAvailable } from '../ledger.js';
import type { Currency } from '../money.js';
import { enforceLimit } from './limits.js';
import { findUser } from './users.js';

export interface Transfer {
  id: string;
  from_user_id: string;
  to_user_id: string;
  currency: Currency;
  amount: number;
  note: string | null;
  ledger_transaction_id: number;
  created_at: string;
}

export interface TransferInput {
  to: string; // user id or handle
  currency: Currency;
  amount: number;
  note?: string;
}

/** Moves money between two wallets of the same currency in one ledger transaction. */
export async function createTransfer(client: Client, fromUserId: string, input: TransferInput): Promise<Transfer> {
  const recipient = await findUser(client, input.to);
  if (!recipient) throw notFound('Recipient');
  if (recipient.id === fromUserId) throw new ApiError(422, 'same_account', 'You cannot send money to yourself');

  const locked = await lockUserAccounts(client, [fromUserId, recipient.id], input.currency);
  const from = locked.get(fromUserId)!;
  const to = locked.get(recipient.id)!;

  await enforceLimit(client, fromUserId, input.currency, 'transfer', input.amount);
  requireAvailable(from, input.amount);

  const txnId = await postTransaction(client, {
    type: 'transfer',
    currency: input.currency,
    description: input.note ? `Transfer: ${input.note}` : 'Transfer',
    entries: [
      { accountId: from.wallet.id, direction: 'debit', amount: input.amount },
      { accountId: to.wallet.id, direction: 'credit', amount: input.amount },
    ],
  });
  const { rows } = await client.query<Transfer>(
    `INSERT INTO transfers (from_user_id, to_user_id, currency, amount, note, ledger_transaction_id)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [fromUserId, recipient.id, input.currency, input.amount, input.note ?? null, txnId],
  );
  return rows[0]!;
}

export interface TransferView extends Transfer {
  direction: 'sent' | 'received';
  counterparty: { id: string; handle: string; name: string };
}

export async function listTransfers(db: Pool | Client, userId: string, limit = 50): Promise<TransferView[]> {
  const { rows } = await db.query<TransferView>(
    `SELECT t.*,
            CASE WHEN t.from_user_id = $1 THEN 'sent' ELSE 'received' END AS direction,
            json_build_object('id', u.id, 'handle', u.handle, 'name', u.name) AS counterparty
       FROM transfers t
       JOIN users u ON u.id = CASE WHEN t.from_user_id = $1 THEN t.to_user_id ELSE t.from_user_id END
      WHERE t.from_user_id = $1 OR t.to_user_id = $1
      ORDER BY t.created_at DESC, t.id
      LIMIT $2`,
    [userId, limit],
  );
  return rows;
}
