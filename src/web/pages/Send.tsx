import { useState } from 'react';
import { api } from '../api';
import { useLoad, useSubmit } from '../hooks';
import { useFresh } from '../motion';
import { CURRENCIES, formatMoney, parseMajor, type Currency } from '../money';
import type { Transfer, User } from '../types';
import { Button, Card, Empty, Field, Icon, LoadError, Money, Notice, SkeletonRows, When } from '../ui';
import { Balances } from './Wallet';

export function SendPage({ me, users, version, onChange }: { me: User; users: User[]; version: number; onChange: () => void }) {
  const others = users.filter((u) => u.id !== me.id);
  const [to, setTo] = useState(others[0]?.handle ?? '');
  const [currency, setCurrency] = useState<Currency>('USD');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const { submit, busy, message } = useSubmit();
  const transfers = useLoad(() => api<{ data: Transfer[] }>('GET', '/v1/transfers?limit=20').then((r) => r.data), [version]);
  const fresh = useFresh(transfers.data ? transfers.data.map((t) => t.id) : null);

  return (
    <>
      <Balances version={version} />
      <div className="grid stagger">
        <Card title="Send money" lead="Transfers settle at once and cannot be reversed.">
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
            <Field label="To" htmlFor="send-to">
              <select id="send-to" value={to} onChange={(e) => setTo(e.target.value)}>
                {others.map((u) => <option key={u.id} value={u.handle}>{u.name} (@{u.handle})</option>)}
              </select>
            </Field>
            <div className="form-row">
              <Field label="Amount" htmlFor="send-amount">
                <input id="send-amount" inputMode="decimal" placeholder="25.00" value={amount} onChange={(e) => setAmount(e.target.value)} required />
              </Field>
              <Field label="Currency" htmlFor="send-currency">
                <select id="send-currency" value={currency} onChange={(e) => setCurrency(e.target.value as Currency)}>
                  {CURRENCIES.map((c) => <option key={c}>{c}</option>)}
                </select>
              </Field>
            </div>
            <Field label="Note (optional)" htmlFor="send-note">
              <input id="send-note" value={note} maxLength={140} onChange={(e) => setNote(e.target.value)} />
            </Field>
            <Button variant="primary" size="lg" block loading={busy}>Send</Button>
          </form>
          <Notice message={message} />
        </Card>
        <Card title="Recent transfers">
          {transfers.error && !transfers.data ? (
            <LoadError error={transfers.error} onRetry={transfers.reload} />
          ) : !transfers.data ? (
            <SkeletonRows />
          ) : transfers.data.length ? (
            <ul className="rows stagger">
              {transfers.data.map((t) => (
                <li key={t.id} className={fresh.has(t.id) ? 'fresh' : undefined}>
                  <div className="row-main">
                    <span className={`row-icon ${t.direction === 'sent' ? 'out' : 'in'}`} aria-hidden>
                      <Icon name={t.direction === 'sent' ? 'arrowUp' : 'arrowDown'} />
                    </span>
                    <div>
                      <strong>{t.direction === 'sent' ? `To ${t.counterparty.name}` : `From ${t.counterparty.name}`}</strong>
                      <div className="muted small">{t.note ?? 'No note'} · <When iso={t.created_at} /></div>
                    </div>
                  </div>
                  <span className="row-amount"><Money amount={t.direction === 'sent' ? -t.amount : t.amount} currency={t.currency} signed /></span>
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
