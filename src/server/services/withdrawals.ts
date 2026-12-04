import type { Client, Pool } from '../db.js';
import { ApiError, notFound } from '../http/errors.js';
import { lockOwnAccounts, postTransaction, requireAvailable, systemAccountId } from '../ledger.js';
import type { Currency } from '../money.js';
import { enforceLimit } from './limits.js';

export type WithdrawalStatus = 'requested' | 'approved' | 'paid' | 'rejected';
export type WithdrawalAction = 'approve' | 'pay' | 'reject';

export interface Withdrawal {
  id: string;
  user_id: string;
  currency: Currency;
  amount: number;
  destination: string;
  status: WithdrawalStatus;
  reason: string | null;
  created_at: string;
  updated_at: string;
}

const TRANSITIONS: Record<WithdrawalAction, { from: readonly WithdrawalStatus[]; to: WithdrawalStatus }> = {
  approve: { from: ['requested'], to: 'approved' },
  pay: { from: ['approved'], to: 'paid' },
  reject: { from: ['requested', 'approved'], to: 'rejected' },
};

/** The withdrawal state machine. Returns the next status or null if the action is not allowed. */
export function nextWithdrawalStatus(current: WithdrawalStatus, action: WithdrawalAction): WithdrawalStatus | null {
  const t = TRANSITIONS[action];
  return t.from.includes(current) ? t.to : null;
}

/** Moves the amount out of the available balance into pending withdrawals. */
export async function requestWithdrawal(
  client: Client,
  userId: string,
  input: { currency: Currency; amount: number; destination: string },
): Promise<Withdrawal> {
  const accounts = await lockOwnAccounts(client, userId, input.currency);
  await enforceLimit(client, userId, input.currency, 'withdrawal', input.amount);
  requireAvailable(accounts, input.amount);
  const { rows } = await client.query<Withdrawal>(
    `INSERT INTO withdrawals (user_id, currency, amount, destination, status)
     VALUES ($1, $2, $3, $4, 'requested') RETURNING *`,
    [userId, input.currency, input.amount, input.destination],
  );
  const w = rows[0]!;
  await postTransaction(client, {
    type: 'withdrawal_request',
    currency: input.currency,
    description: `Withdrawal to ${input.destination}`,
    reference: w.id,
    entries: [
      { accountId: accounts.wallet.id, direction: 'debit', amount: input.amount },
      { accountId: accounts.withdrawals_pending.id, direction: 'credit', amount: input.amount },
    ],
  });
  return w;
}

/**
 * Applies an admin action. Approve only changes status. Pay sends the held
 * money out of settlement cash. Reject returns it to the wallet.
 */
export async function transitionWithdrawal(
  client: Client,
  id: string,
  action: WithdrawalAction,
  reason?: string,
): Promise<Withdrawal> {
  const { rows } = await client.query<Withdrawal>('SELECT * FROM withdrawals WHERE id = $1 FOR UPDATE', [id]);
  const w = rows[0];
  if (!w) throw notFound('Withdrawal');
  const next = nextWithdrawalStatus(w.status, action);
  if (!next) {
    throw new ApiError(409, 'invalid_transition', `Cannot ${action} a withdrawal that is ${w.status}`, {
      status: w.status,
      action,
    });
  }

  if (action !== 'approve') {
    const accounts = await lockOwnAccounts(client, w.user_id, w.currency);
    const creditTo = action === 'pay' ? await systemAccountId(client, 'settlement_cash', w.currency) : accounts.wallet.id;
    await postTransaction(client, {
      type: action === 'pay' ? 'withdrawal_pay' : 'withdrawal_reject',
      currency: w.currency,
      description: action === 'pay' ? `Withdrawal paid to ${w.destination}` : `Withdrawal rejected${reason ? `: ${reason}` : ''}`,
      reference: w.id,
      entries: [
        { accountId: accounts.withdrawals_pending.id, direction: 'debit', amount: w.amount },
        { accountId: creditTo, direction: 'credit', amount: w.amount },
      ],
    });
  }
  const updated = await client.query<Withdrawal>(
    `UPDATE withdrawals SET status = $2, reason = coalesce($3, reason), updated_at = now() WHERE id = $1 RETURNING *`,
    [id, next, reason ?? null],
  );
  return updated.rows[0]!;
}

export async function listWithdrawals(
  db: Pool | Client,
  filter: { userId?: string; status?: WithdrawalStatus },
  limit = 50,
): Promise<(Withdrawal & { user_handle: string; user_name: string })[]> {
  const { rows } = await db.query<Withdrawal & { user_handle: string; user_name: string }>(
    `SELECT w.*, u.handle AS user_handle, u.name AS user_name
       FROM withdrawals w JOIN users u ON u.id = w.user_id
      WHERE ($1::uuid IS NULL OR w.user_id = $1) AND ($2::text IS NULL OR w.status = $2)
      ORDER BY w.created_at DESC, w.id LIMIT $3`,
    [filter.userId ?? null, filter.status ?? null, limit],
  );
  return rows;
}
