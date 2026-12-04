import type { Currency } from './money';

export interface User { id: string; handle: string; name: string }
export interface Balance { currency: Currency; available: number; on_hold: number; pending_withdrawals: number; total: number }
export interface StatementLine { entry_id: number; type: string; description: string; amount: number; balance_after: number; created_at: string }
export interface Statement { currency: Currency; balance: number; lines: StatementLine[]; next_before: number | null }
export interface Transfer { id: string; currency: Currency; amount: number; note: string | null; created_at: string; direction: 'sent' | 'received'; counterparty: User }
export interface Hold { id: string; currency: Currency; amount: number; captured_amount: number; released_amount: number; merchant: string; status: string; expires_at: string; created_at: string }
export interface Withdrawal { id: string; currency: Currency; amount: number; destination: string; status: string; reason: string | null; created_at: string; user_handle: string; user_name: string }
export interface LimitStatus { kind: string; currency: Currency; per_txn_max: number; daily_max: number; used_today: number; remaining_today: number }
export interface TrialBalanceRow { account_id: string; code: string; kind: string; currency: Currency; user_handle: string | null; normal_side: string; debits: number; credits: number; balance: number; debit_balance: number; credit_balance: number; cached_balance: number | null; cached_matches: boolean }
export interface TrialBalance { rows: TrialBalanceRow[]; totals: { currency: Currency; debits: number; credits: number; debit_balances: number; credit_balances: number; balanced: boolean }[]; cached_mismatches: number; balanced: boolean; generated_at: string }
export interface LedgerTxn { id: number; type: string; description: string; created_at: string; entries: { account_code: string; direction: string; amount: number; currency: Currency }[] }
