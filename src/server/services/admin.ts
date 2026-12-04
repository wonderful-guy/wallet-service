import type { Client, Pool } from '../db.js';
import type { Currency } from '../money.js';

export interface TrialBalanceRow {
  account_id: string;
  code: string;
  kind: string;
  currency: Currency;
  user_handle: string | null;
  normal_side: 'debit' | 'credit';
  debits: number;
  credits: number;
  /** Net balance on the account's normal side. */
  balance: number;
  debit_balance: number;
  credit_balance: number;
  /** Cached balance on the account row, null for system accounts. */
  cached_balance: number | null;
  cached_matches: boolean;
}

export interface TrialBalanceTotal {
  currency: Currency;
  debits: number;
  credits: number;
  debit_balances: number;
  credit_balances: number;
  balanced: boolean;
}

export interface TrialBalance {
  generated_at: string;
  rows: TrialBalanceRow[];
  totals: TrialBalanceTotal[];
  cached_mismatches: number;
  balanced: boolean;
}

/**
 * Trial balance built straight from ledger entries. Debit and credit
 * balances must match per currency, and every cached user balance must
 * equal the sum of its entries.
 */
export async function trialBalance(db: Pool | Client): Promise<TrialBalance> {
  const { rows } = await db.query<{
    account_id: string;
    code: string;
    kind: string;
    currency: Currency;
    user_handle: string | null;
    normal_side: 'debit' | 'credit';
    tracks_balance: boolean;
    cached: number;
    debits: number;
    credits: number;
  }>(
    `SELECT a.id AS account_id, a.code, a.kind, a.currency, u.handle AS user_handle, a.normal_side,
            a.tracks_balance, a.balance AS cached,
            coalesce(sum(e.amount) FILTER (WHERE e.direction = 'debit'), 0)::bigint AS debits,
            coalesce(sum(e.amount) FILTER (WHERE e.direction = 'credit'), 0)::bigint AS credits
       FROM accounts a
       LEFT JOIN users u ON u.id = a.user_id
       LEFT JOIN ledger_entries e ON e.account_id = a.id
      GROUP BY a.id, u.handle
      ORDER BY a.currency, a.user_id NULLS FIRST, u.handle, a.kind`,
  );
  const totals = new Map<Currency, TrialBalanceTotal>();
  let mismatches = 0;
  const out: TrialBalanceRow[] = rows.map((r) => {
    const net = r.debits - r.credits;
    const balance = r.normal_side === 'debit' ? net : -net;
    const matches = !r.tracks_balance || r.cached === balance;
    if (!matches) mismatches++;
    const t = totals.get(r.currency) ?? {
      currency: r.currency, debits: 0, credits: 0, debit_balances: 0, credit_balances: 0, balanced: true,
    };
    t.debits += r.debits;
    t.credits += r.credits;
    t.debit_balances += Math.max(net, 0);
    t.credit_balances += Math.max(-net, 0);
    totals.set(r.currency, t);
    return {
      account_id: r.account_id,
      code: r.code,
      kind: r.kind,
      currency: r.currency,
      user_handle: r.user_handle,
      normal_side: r.normal_side,
      debits: r.debits,
      credits: r.credits,
      balance,
      debit_balance: Math.max(net, 0),
      credit_balance: Math.max(-net, 0),
      cached_balance: r.tracks_balance ? r.cached : null,
      cached_matches: matches,
    };
  });
  const totalList = [...totals.values()].map((t) => ({
    ...t,
    balanced: t.debits === t.credits && t.debit_balances === t.credit_balances,
  }));
  return {
    generated_at: new Date().toISOString(),
    rows: out,
    totals: totalList,
    cached_mismatches: mismatches,
    balanced: mismatches === 0 && totalList.every((t) => t.balanced),
  };
}

export interface LedgerTransactionView {
  id: number;
  type: string;
  description: string;
  reference: string | null;
  created_at: string;
  entries: { account_code: string; direction: 'debit' | 'credit'; amount: number; currency: Currency }[];
}

export async function recentTransactions(db: Pool | Client, limit = 50): Promise<LedgerTransactionView[]> {
  const { rows } = await db.query<LedgerTransactionView>(
    `SELECT t.id, t.type, t.description, t.reference, t.created_at,
            json_agg(json_build_object('account_code', a.code, 'direction', e.direction,
                                       'amount', e.amount, 'currency', e.currency) ORDER BY e.id) AS entries
       FROM (SELECT * FROM ledger_transactions ORDER BY id DESC LIMIT $1) t
       JOIN ledger_entries e ON e.transaction_id = t.id
       JOIN accounts a ON a.id = e.account_id
      GROUP BY t.id, t.type, t.description, t.reference, t.created_at
      ORDER BY t.id DESC`,
    [limit],
  );
  return rows;
}
