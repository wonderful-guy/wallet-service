import { useState } from 'react';
import { api } from '../api';
import { useLoad, useSubmit } from '../hooks';
import { CURRENCIES, formatMoney, parseMajor, type Currency } from '../money';
import type { Transfer, User } from '../types';
import { Card, Empty, Money, Notice, When } from '../ui';
import { Balances } from './Wallet';

export function SendPage({ me, users, version, onChange }: { me: User; users: User[]; version: number; onChange: () => void }) {
  const others = users.filter((u) => u.id !== me.id);
  const [to, setTo] = useState(others[0]?.handle ?? '');
  const [currency, setCurrency] = useState<Currency>('USD');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const { submit, busy, message } = useSubmit();
  const transfers = useLoad(() => api<{ data: Transfer[] }>('GET', '/v1/transfers?limit=20').then((r) => r.data), [version]);

  return (
    <>
      <Balances version={version} />
      <div className="grid">
        <Card title="Send money">
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault();
              const minor = parseMajor(amount);
              void submit(async (key) => {
                if (!minor) throw new Error('Enter an amount like 25.00');
                await api('POST', '/v1/transfers', { key, body: { to, currency, amount: minor, ...(note ? { note } : {}) } });
                setAmount('');
                setNote('');
                onChange();
                return `Sent ${formatMoney(minor, currency)} to @${to}`;
              });
            }}
          >
            <label>To
              <select value={to} onChange={(e) => setTo(e.target.value)}>
                {others.map((u) => <option key={u.id} value={u.handle}>{u.name} (@{u.handle})</option>)}
              </select>
            </label>
            <label>Currency
              <select value={currency} onChange={(e) => setCurrency(e.target.value as Currency)}>
                {CURRENCIES.map((c) => <option key={c}>{c}</option>)}
              </select>
            </label>
            <label>Amount
              <input inputMode="decimal" placeholder="25.00" value={amount} onChange={(e) => setAmount(e.target.value)} required />
            </label>
            <label>Note (optional)
              <input value={note} maxLength={140} onChange={(e) => setNote(e.target.value)} />
            </label>
            <button className="primary" disabled={busy}>{busy ? 'Sending...' : 'Send'}</button>
          </form>
          <Notice message={message} />
        </Card>
        <Card title="Recent transfers">
          {transfers.data?.length ? (
            <ul className="rows">
              {transfers.data.map((t) => (
                <li key={t.id}>
                  <div>
                    <strong>{t.direction === 'sent' ? `To ${t.counterparty.name}` : `From ${t.counterparty.name}`}</strong>
                    <div className="muted small">{t.note ?? 'No note'} · <When iso={t.created_at} /></div>
                  </div>
                  <Money amount={t.direction === 'sent' ? -t.amount : t.amount} currency={t.currency} signed />
                </li>
              ))}
            </ul>
          ) : (
            <Empty>No transfers yet.</Empty>
          )}
        </Card>
      </div>
    </>
  );
}
