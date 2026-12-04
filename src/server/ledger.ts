import type { Client } from './db.js';
import { insufficientFunds } from './http/errors.js';
import type { Currency } from './money.js';

export type Direction = 'debit' | 'credit';
export type TransactionType =
  | 'topup'
  | 'transfer'
  | 'hold_authorize'
  | 'hold_capture'
  | 'hold_release'
  | 'withdrawal_request'
  | 'withdrawal_pay'
  | 'withdrawal_reject';

export interface EntryInput {
  accountId: string;
  direction: Direction;
  amount: number;
}

export interface PostInput {
  type: TransactionType;
  currency: Currency;
  description: string;
  reference?: string;
  entries: EntryInput[];
}

export type UserAccountKind = 'wallet' | 'holds' | 'withdrawals_pending';

export interface UserAccounts {
  wallet: AccountRow;
  holds: AccountRow;
  withdrawals_pending: AccountRow;
}

export interface AccountRow {
  id: string;
  kind: UserAccountKind;
  balance: number;
}

/** Throws unless debits equal credits and every amount is a positive integer. */
export function assertBalanced(entries: EntryInput[]): void {
  if (entries.length < 2) throw new Error('A ledger transaction needs at least two entries');
  let net = 0;
  for (const e of entries) {
    if (!Number.isSafeInteger(e.amount) || e.amount <= 0) throw new Error(`Invalid entry amount ${e.amount}`);
    net += e.direction === 'debit' ? e.amount : -e.amount;
  }
  if (net !== 0) throw new Error(`Unbalanced ledger transaction (debits - credits = ${net})`);
}

/**
 * Writes one ledger transaction and its entries. Must run inside a database
 * transaction: the deferred trigger checks the balance again at COMMIT, and
 * the entry trigger updates cached balances (failing on overdraft).
 */
export async function postTransaction(client: Client, input: PostInput): Promise<number> {
  assertBalanced(input.entries);
  const { rows } = await client.query<{ id: number }>(
    'INSERT INTO ledger_transactions (type, description, reference) VALUES ($1, $2, $3) RETURNING id',
    [input.type, input.description, input.reference ?? null],
  );
  const txnId = rows[0]!.id;
  await client.query(
    `INSERT INTO ledger_entries (transaction_id, account_id, currency, direction, amount)
     SELECT $1, a, $2, d, m FROM unnest($3::uuid[], $4::text[], $5::bigint[]) AS t(a, d, m)`,
    [
      txnId,
      input.currency,
      input.entries.map((e) => e.accountId),
      input.entries.map((e) => e.direction),
      input.entries.map((e) => e.amount),
    ],
  );
  return txnId;
}

/**
 * Locks the user accounts of the given users in one currency, always in
 * account id order. Every code path that moves user money goes through
 * here first, so two transactions can never wait on each other in a cycle.
 */
export async function lockUserAccounts(
  client: Client,
  userIds: string[],
  currency: Currency,
): Promise<Map<string, UserAccounts>> {
  const { rows } = await client.query<AccountRow & { user_id: string }>(
    `SELECT id, user_id, kind, balance FROM accounts
      WHERE user_id = ANY($1::uuid[]) AND currency = $2
      ORDER BY id
      FOR UPDATE`,
    [userIds, currency],
  );
  const out = new Map<string, UserAccounts>();
  for (const userId of userIds) {
    const mine = rows.filter((r) => r.user_id === userId);
    const pick = (kind: UserAccountKind) => {
      const row = mine.find((r) => r.kind === kind);
      if (!row) throw new Error(`User ${userId} has no ${kind} account in ${currency}`);
      return { id: row.id, kind: row.kind, balance: row.balance };
    };
    out.set(userId, { wallet: pick('wallet'), holds: pick('holds'), withdrawals_pending: pick('withdrawals_pending') });
  }
  return out;
}

export async function lockOwnAccounts(client: Client, userId: string, currency: Currency): Promise<UserAccounts> {
  return (await lockUserAccounts(client, [userId], currency)).get(userId)!;
}

export async function systemAccountId(
  client: Client,
  kind: 'settlement_cash' | 'merchant_payable',
  currency: Currency,
): Promise<string> {
  const { rows } = await client.query<{ id: string }>('SELECT id FROM accounts WHERE code = $1', [
    `system:${kind}:${currency}`,
  ]);
  if (!rows[0]) throw new Error(`Missing system account ${kind} for ${currency}`);
  return rows[0].id;
}

export function requireAvailable(accounts: UserAccounts, amount: number): void {
  if (accounts.wallet.balance < amount) throw insufficientFunds(accounts.wallet.balance, amount);
}
