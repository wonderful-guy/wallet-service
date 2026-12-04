import { useState } from 'react';
import { api } from '../api';
import { useLoad, useSubmit } from '../hooks';
import { CURRENCIES, formatMoney, parseMajor, type Currency } from '../money';
import type { Hold } from '../types';
import { Card, Empty, Money, Notice, Status, When } from '../ui';
import { Balances } from './Wallet';

function HoldRow({ hold, onChange }: { hold: Hold; onChange: () => void }) {
  const [amount, setAmount] = useState((hold.amount / 100).toFixed(2));
  const { submit, busy, message } = useSubmit();
  const remaining = hold.amount - hold.captured_amount - hold.released_amount;
  return (
    <li className="hold">
      <div className="hold-main">
        <div>
          <strong>{hold.merchant}</strong> <Status value={hold.status} />
          <div className="muted small">
            Authorized {formatMoney(hold.amount, hold.currency)}
            {hold.captured_amount > 0 && ` · captured ${formatMoney(hold.captured_amount, hold.currency)}`}
            {hold.released_amount > 0 && ` · released ${formatMoney(hold.released_amount, hold.currency)}`}
            {hold.status === 'authorized' && <> · expires <When iso={hold.expires_at} /></>}
          </div>
        </div>
        <Money amount={remaining} currency={hold.currency} />
      </div>
      {hold.status === 'authorized' && (
        <form
          className="inline"
          onSubmit={(e) => {
            e.preventDefault();
            const minor = parseMajor(amount);
            void submit(async (key) => {
              if (!minor) throw new Error('Enter an amount like 18.00');
              await api('POST', `/v1/holds/${hold.id}/capture`, { key, body: { amount: minor } });
              onChange();
              return `Captured ${formatMoney(minor, hold.currency)}`;
            });
          }}
        >
          <label className="sr-only" htmlFor={`cap-${hold.id}`}>Capture amount</label>
          <input id={`cap-${hold.id}`} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <button disabled={busy}>Capture</button>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() =>
              void submit(async (key) => {
                await api('POST', `/v1/holds/${hold.id}/release`, { key });
                onChange();
                return 'Released';
              })
            }
          >
            Release
          </button>
        </form>
      )}
      <Notice message={message} />
    </li>
  );
}

export function HoldsPage({ version, onChange }: { version: number; onChange: () => void }) {
  const [merchant, setMerchant] = useState('Corner Bistro');
  const [currency, setCurrency] = useState<Currency>('USD');
  const [amount, setAmount] = useState('60.00');
  const [minutes, setMinutes] = useState('60');
  const { submit, busy, message } = useSubmit();
  const holds = useLoad(() => api<{ data: Hold[] }>('GET', '/v1/holds?limit=30').then((r) => r.data), [version]);

  return (
    <>
      <Balances version={version} />
      <div className="grid">
        <Card title="Authorize a hold">
          <p className="muted small">Works like a card authorization at a hotel or gas pump. Funds leave your available balance now and settle later.</p>
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault();
              const minor = parseMajor(amount);
              void submit(async (key) => {
                if (!minor) throw new Error('Enter an amount like 60.00');
                const ttl = Number(minutes);
                if (!Number.isInteger(ttl) || ttl < 1) throw new Error('Expiry must be a whole number of minutes');
                await api('POST', '/v1/holds', { key, body: { merchant, currency, amount: minor, expires_in_seconds: ttl * 60 } });
                onChange();
                return `Held ${formatMoney(minor, currency)} for ${merchant}`;
              });
            }}
          >
            <label>Merchant<input value={merchant} onChange={(e) => setMerchant(e.target.value)} required maxLength={80} /></label>
            <label>Currency
              <select value={currency} onChange={(e) => setCurrency(e.target.value as Currency)}>
                {CURRENCIES.map((c) => <option key={c}>{c}</option>)}
              </select>
            </label>
            <label>Amount<input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required /></label>
            <label>Expires in (minutes)<input inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} required /></label>
            <button className="primary" disabled={busy}>{busy ? 'Authorizing...' : 'Authorize'}</button>
          </form>
          <Notice message={message} />
        </Card>
        <Card title="Your holds">
          {holds.data?.length ? (
            <ul className="rows holds">{holds.data.map((h) => <HoldRow key={h.id} hold={h} onChange={onChange} />)}</ul>
          ) : (
            <Empty>No holds yet.</Empty>
          )}
        </Card>
      </div>
    </>
  );
}
