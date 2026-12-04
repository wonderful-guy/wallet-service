import { useState } from 'react';
import { api } from '../api';
import { useLoad, useSubmit } from '../hooks';
import { CURRENCIES, formatMoney, parseMajor, type Currency } from '../money';
import type { Balance, Statement, StatementLine } from '../types';
import { Card, Empty, Money, Notice, When } from '../ui';

export function Balances({ version }: { version: number }) {
  const balances = useLoad(() => api<{ data: Balance[] }>('GET', '/v1/balances').then((r) => r.data), [version]);
  return (
    <div className="balances">
      {(balances.data ?? []).map((b) => (
        <div className="balance" key={b.currency}>
          <div className="muted small">{b.currency} available</div>
          <div className="big"><Money amount={b.available} currency={b.currency} /></div>
          <div className="muted small">
            On hold {formatMoney(b.on_hold, b.currency)} · Pending withdrawals {formatMoney(b.pending_withdrawals, b.currency)}
          </div>
        </div>
      ))}
    </div>
  );
}

function TopUp({ onChange }: { onChange: () => void }) {
  const [currency, setCurrency] = useState<Currency>('USD');
  const [amount, setAmount] = useState('100.00');
  const [card, setCard] = useState('pm_demo_visa');
  const { submit, busy, message } = useSubmit();

  return (
    <Card title="Top up">
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          const minor = parseMajor(amount);
          void submit(async (key) => {
            if (!minor) throw new Error('Enter an amount like 25.00');
            await api('POST', '/v1/topups', { key, body: { currency, amount: minor, payment_method: card } });
            onChange();
            return `Added ${formatMoney(minor, currency)}`;
          });
        }}
      >
        <label>Currency
          <select value={currency} onChange={(e) => setCurrency(e.target.value as Currency)}>
            {CURRENCIES.map((c) => <option key={c}>{c}</option>)}
          </select>
        </label>
        <label>Amount
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required />
        </label>
        <label>Test card
          <select value={card} onChange={(e) => setCard(e.target.value)}>
            <option value="pm_demo_visa">Visa ending 4242 (approves)</option>
            <option value="pm_demo_declined">Card that declines</option>
            <option value="pm_demo_insufficient_funds">Card with no funds</option>
          </select>
        </label>
        <button className="primary" disabled={busy}>{busy ? 'Charging...' : 'Top up'}</button>
      </form>
      <Notice message={message} />
    </Card>
  );
}

function StatementCard({ version }: { version: number }) {
  const [currency, setCurrency] = useState<Currency>('USD');
  const [older, setOlder] = useState<StatementLine[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const page = useLoad(async () => {
    const s = await api<Statement>('GET', `/v1/wallets/${currency}/statement?limit=15`);
    setOlder([]);
    setCursor(s.next_before);
    return s;
  }, [currency, version]);

  const more = async () => {
    if (cursor === null) return;
    const s = await api<Statement>('GET', `/v1/wallets/${currency}/statement?limit=15&before=${cursor}`);
    setOlder((o) => [...o, ...s.lines]);
    setCursor(s.next_before);
  };
  const lines = [...(page.data?.lines ?? []), ...older];

  return (
    <Card
      title="Statement"
      actions={
        <div className="seg" role="group" aria-label="Currency">
          {CURRENCIES.map((c) => (
            <button key={c} className={c === currency ? 'active' : ''} onClick={() => setCurrency(c)} aria-pressed={c === currency}>{c}</button>
          ))}
        </div>
      }
    >
      {lines.length === 0 ? (
        <Empty>No activity in {currency} yet.</Empty>
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Date</th><th>Description</th><th className="num">Amount</th><th className="num">Balance</th></tr></thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.entry_id}>
                  <td><When iso={l.created_at} /></td>
                  <td>{l.description}</td>
                  <td className="num"><Money amount={l.amount} currency={currency} signed /></td>
                  <td className="num"><Money amount={l.balance_after} currency={currency} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {cursor !== null && <button className="link" onClick={() => void more()}>Load older</button>}
    </Card>
  );
}

export function WalletPage({ version, onChange }: { version: number; onChange: () => void }) {
  return (
    <>
      <Balances version={version} />
      <div className="grid">
        <TopUp onChange={onChange} />
        <StatementCard version={version} />
      </div>
    </>
  );
}
