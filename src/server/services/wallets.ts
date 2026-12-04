import type { Client, Pool } from '../db.js';
import type { TransactionType } from '../ledger.js';
import { CURRENCIES, type Currency } from '../money.js';

export interface WalletBalance {
  currency: Currency;
  /** Spendable now. */
  available: number;
  /** Reserved by authorization holds. */
  on_hold: number;
  /** Reserved by withdrawals that are not paid or rejected yet. */
  pending_withdrawals: number;
  /** available + on_hold + pending_withdrawals. */
  total: number;
}

export async function getBalances(db: Pool | Client, userId: string): Promise<WalletBalance[]> {
  const { rows } = await db.query<{ currency: Currency; kind: string; balance: number }>(
    'SELECT currency, kind, balance FROM accounts WHERE user_id = $1 ORDER BY currency',
    [userId],
  );
  const byCurrency = new Map<Currency, WalletBalance>();
  for (const r of rows) {
    const b = byCurrency.get(r.currency) ?? { currency: r.currency, available: 0, on_hold: 0, pending_withdrawals: 0, total: 0 };
    if (r.kind === 'wallet') b.available = r.balance;
    if (r.kind === 'holds') b.on_hold = r.balance;
    if (r.kind === 'withdrawals_pending') b.pending_withdrawals = r.balance;
    b.total = b.available + b.on_hold + b.pending_withdrawals;
    byCurrency.set(r.currency, b);
  }
  return CURRENCIES.flatMap((c) => byCurrency.get(c) ?? []);
}

export interface StatementLine {
  entry_id: number;
  transaction_id: number;
  type: TransactionType;
  description: string;
  reference: string | null;
  /** Positive when money came into the wallet, negative when it left. */
  amount: number;
  /** Available balance right after this line. */
  balance_after: number;
  created_at: string;
}

export interface Statement {
  currency: Currency;
  balance: number;
  lines: StatementLine[];
  /** Pass as ?before= to get the next (older) page, or null at the end. */
  next_before: number | null;
}

/**
 * Statement of the available balance, newest first. The running balance
 * is written on each entry when it is inserted (under the account lock),
 * so a page is a plain index scan instead of a window over all history.
 */
export async function getStatement(
  db: Pool | Client,
  userId: string,
  currency: Currency,
  opts: { limit: number; before?: number },
): Promise<Statement> {
  const account = (
    await db.query<{ id: string; balance: number }>(
      `SELECT id, balance FROM accounts WHERE user_id = $1 AND currency = $2 AND kind = 'wallet'`,
      [userId, currency],
    )
  ).rows[0];
  if (!account) return { currency, balance: 0, lines: [], next_before: null };
  const { rows } = await db.query<StatementLine>(
    `SELECT e.id AS entry_id, e.transaction_id, t.type, t.description, t.reference,
            CASE WHEN e.direction = 'credit' THEN e.amount ELSE -e.amount END AS amount,
            e.balance_after, e.created_at
       FROM ledger_entries e JOIN ledger_transactions t ON t.id = e.transaction_id
      WHERE e.account_id = $1 AND ($2::bigint IS NULL OR e.id < $2)
      ORDER BY e.id DESC
      LIMIT $3`,
    [account.id, opts.before ?? null, opts.limit + 1],
  );
  const more = rows.length > opts.limit;
  const lines = more ? rows.slice(0, opts.limit) : rows;
  return { currency, balance: account.balance, lines, next_before: more ? lines[lines.length - 1]!.entry_id : null };
}
