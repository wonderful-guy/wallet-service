import { useState } from 'react';
import { api } from '../api';
import { useLoad, useSubmit } from '../hooks';
import { CURRENCIES, formatMoney, parseMajor, type Currency } from '../money';
import type { LimitStatus, Withdrawal } from '../types';
import { Card, Empty, Money, Notice, Status, When } from '../ui';
import { Balances } from './Wallet';

export function WithdrawPage({ version, onChange }: { version: number; onChange: () => void }) {
  const [currency, setCurrency] = useState<Currency>('USD');
  const [amount, setAmount] = useState('');
  const [destination, setDestination] = useState('Checking ending 1234');
  const { submit, busy, message } = useSubmit();
  const list = useLoad(() => api<{ data: Withdrawal[] }>('GET', '/v1/withdrawals?limit=20').then((r) => r.data), [version]);
  const limits = useLoad(() => api<{ data: LimitStatus[] }>('GET', '/v1/limits').then((r) => r.data), [version]);

  return (
    <>
      <Balances version={version} />
      <div className="grid">
        <Card title="Withdraw to bank">
          <p className="muted small">Funds are held while the request waits for review. An admin approves, then marks it paid, or rejects it and the money comes back.</p>
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault();
              const minor = parseMajor(amount);
              void submit(async (key) => {
                if (!minor) throw new Error('Enter an amount like 250.00');
                await api('POST', '/v1/withdrawals', { key, body: { currency, amount: minor, destination } });
                setAmount('');
                onChange();
                return `Requested ${formatMoney(minor, currency)} to ${destination}`;
              });
            }}
          >
            <label>Currency
              <select value={currency} onChange={(e) => setCurrency(e.target.value as Currency)}>
                {CURRENCIES.map((c) => <option key={c}>{c}</option>)}
              </select>
            </label>
            <label>Amount<input inputMode="decimal" placeholder="250.00" value={amount} onChange={(e) => setAmount(e.target.value)} required /></label>
            <label>Bank account<input value={destination} maxLength={80} onChange={(e) => setDestination(e.target.value)} required /></label>
            <button className="primary" disabled={busy}>{busy ? 'Requesting...' : 'Request withdrawal'}</button>
          </form>
          <Notice message={message} />
        </Card>
        <Card title="Your withdrawals">
          {list.data?.length ? (
            <ul className="rows">
              {list.data.map((w) => (
                <li key={w.id}>
                  <div>
                    <strong>{w.destination}</strong> <Status value={w.status} />
                    <div className="muted small"><When iso={w.created_at} />{w.reason ? ` · ${w.reason}` : ''}</div>
                  </div>
                  <Money amount={w.amount} currency={w.currency} />
                </li>
              ))}
            </ul>
          ) : (
            <Empty>No withdrawals yet.</Empty>
          )}
        </Card>
        <Card title="Limits today (UTC)">
          <div className="table-wrap">
            <table>
              <thead><tr><th>Kind</th><th>Currency</th><th className="num">Per transaction</th><th className="num">Daily</th><th className="num">Used</th></tr></thead>
              <tbody>
                {(limits.data ?? []).map((l) => (
                  <tr key={`${l.kind}-${l.currency}`}>
                    <td>{l.kind}</td>
                    <td>{l.currency}</td>
                    <td className="num">{formatMoney(l.per_txn_max, l.currency)}</td>
                    <td className="num">{formatMoney(l.daily_max, l.currency)}</td>
                    <td className="num">{formatMoney(l.used_today, l.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
    </>
  );
}
