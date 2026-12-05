import { useState } from 'react';
import { api } from '../api';
import { useLoad, useSubmit } from '../hooks';
import { useFresh } from '../motion';
import { CURRENCIES, formatMoney, parseMajor, type Currency } from '../money';
import type { LimitStatus, Withdrawal } from '../types';
import { Button, Card, Empty, Field, Icon, LoadError, Money, Notice, SkeletonRows, Status, When } from '../ui';
import { Balances } from './Wallet';

function Usage({ limit }: { limit: LimitStatus }) {
  const share = limit.daily_max > 0 ? Math.min(1, limit.used_today / limit.daily_max) : 0;
  const tone = share >= 1 ? ' full' : share >= 0.8 ? ' high' : '';
  return (
    <span className="usage">
      {formatMoney(limit.used_today, limit.currency)}
      <span className={`usage-bar${tone}`} aria-hidden><span style={{ width: `${share * 100}%` }} /></span>
    </span>
  );
}

export function WithdrawPage({ version, onChange }: { version: number; onChange: () => void }) {
  const [currency, setCurrency] = useState<Currency>('USD');
  const [amount, setAmount] = useState('');
  const [destination, setDestination] = useState('Checking ending 1234');
  const { submit, busy, message } = useSubmit();
  const list = useLoad(() => api<{ data: Withdrawal[] }>('GET', '/v1/withdrawals?limit=20').then((r) => r.data), [version]);
  const limits = useLoad(() => api<{ data: LimitStatus[] }>('GET', '/v1/limits').then((r) => r.data), [version]);
  const fresh = useFresh(list.data ? list.data.map((w) => w.id) : null);

  return (
    <>
      <Balances version={version} />
      <div className="grid stagger">
        <Card title="Withdraw to bank" lead="Funds are held while the request waits for review. An admin approves, then marks it paid, or rejects it and the money comes back.">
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
            <div className="form-row">
              <Field label="Amount" htmlFor="wd-amount">
                <input id="wd-amount" inputMode="decimal" placeholder="250.00" value={amount} onChange={(e) => setAmount(e.target.value)} required />
              </Field>
              <Field label="Currency" htmlFor="wd-currency">
                <select id="wd-currency" value={currency} onChange={(e) => setCurrency(e.target.value as Currency)}>
                  {CURRENCIES.map((c) => <option key={c}>{c}</option>)}
                </select>
              </Field>
            </div>
            <Field label="Bank account" htmlFor="wd-destination">
              <input id="wd-destination" value={destination} maxLength={80} onChange={(e) => setDestination(e.target.value)} required />
            </Field>
            <Button variant="primary" size="lg" block loading={busy}>Request withdrawal</Button>
          </form>
          <Notice message={message} />
        </Card>
        <Card title="Your withdrawals">
          {list.error && !list.data ? (
            <LoadError error={list.error} onRetry={list.reload} />
          ) : !list.data ? (
            <SkeletonRows />
          ) : list.data.length ? (
            <ul className="rows stagger">
              {list.data.map((w) => (
                <li key={w.id} className={fresh.has(w.id) ? 'fresh' : undefined}>
                  <div className="row-main">
                    <span className="row-icon out" aria-hidden><Icon name="bank" /></span>
                    <div>
                      <div className="row-title">{w.destination} <Status value={w.status} /></div>
                      <div className="muted small"><When iso={w.created_at} />{w.reason ? ` · ${w.reason}` : ''}</div>
                    </div>
                  </div>
                  <span className="row-amount"><Money amount={w.amount} currency={w.currency} /></span>
                </li>
              ))}
            </ul>
          ) : (
            <Empty>No withdrawals yet.</Empty>
          )}
        </Card>
        <Card title="Limits today (UTC)" className="wide">
          {limits.error && !limits.data ? (
            <LoadError error={limits.error} onRetry={limits.reload} />
          ) : !limits.data ? (
            <SkeletonRows rows={3} avatar={false} />
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Kind</th><th>Currency</th><th className="num">Per transaction</th><th className="num">Daily</th><th className="num">Used</th></tr></thead>
                <tbody>
                  {limits.data.map((l) => (
                    <tr key={`${l.kind}-${l.currency}`}>
                      <td className="cap">{l.kind.replace(/_/g, ' ')}</td>
                      <td>{l.currency}</td>
                      <td className="num">{formatMoney(l.per_txn_max, l.currency)}</td>
                      <td className="num">{formatMoney(l.daily_max, l.currency)}</td>
                      <td className="num"><Usage limit={l} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
