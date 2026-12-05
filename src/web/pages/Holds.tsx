import { useState } from 'react';
import { api } from '../api';
import { useLoad, useSubmit } from '../hooks';
import { useFresh } from '../motion';
import { CURRENCIES, formatMoney, parseMajor, type Currency } from '../money';
import type { Hold } from '../types';
import { Button, Card, ConfirmDialog, Empty, Field, Icon, LoadError, Money, Notice, SkeletonRows, Status, When } from '../ui';
import { Balances } from './Wallet';

function HoldRow({ hold, fresh, onChange }: { hold: Hold; fresh: boolean; onChange: () => void }) {
  const [amount, setAmount] = useState((hold.amount / 100).toFixed(2));
  const [confirming, setConfirming] = useState(false);
  const { submit, busy, message } = useSubmit();
  const remaining = hold.amount - hold.captured_amount - hold.released_amount;
  return (
    <li className={fresh ? 'hold fresh' : 'hold'}>
      <div className="hold-main">
        <div className="row-main">
          <span className="row-icon" aria-hidden><Icon name="lock" /></span>
          <div>
            <div className="row-title">{hold.merchant} <Status value={hold.status} /></div>
            <div className="muted small">
              Authorized {formatMoney(hold.amount, hold.currency)}
              {hold.captured_amount > 0 && ` · captured ${formatMoney(hold.captured_amount, hold.currency)}`}
              {hold.released_amount > 0 && ` · released ${formatMoney(hold.released_amount, hold.currency)}`}
              {hold.status === 'authorized' && <> · expires <When iso={hold.expires_at} /></>}
            </div>
          </div>
        </div>
        <span className="row-amount"><Money amount={remaining} currency={hold.currency} /></span>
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
          <Button variant="primary" loading={busy}>Capture</Button>
          <Button type="button" disabled={busy} onClick={() => setConfirming(true)}>Release</Button>
        </form>
      )}
      <Notice message={message} />
      <ConfirmDialog
        open={confirming}
        title="Release this hold?"
        confirmLabel="Release"
        danger
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          void submit(async (key) => {
            await api('POST', `/v1/holds/${hold.id}/release`, { key });
            onChange();
            return 'Released';
          });
        }}
      >
        <p>{formatMoney(remaining, hold.currency)} held for {hold.merchant} goes back to the available balance. The merchant can no longer capture it.</p>
      </ConfirmDialog>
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
  const fresh = useFresh(holds.data ? holds.data.map((h) => h.id) : null);

  return (
    <>
      <Balances version={version} />
      <div className="grid stagger">
        <Card title="Authorize a hold" lead="Works like a card authorization at a hotel or gas pump. Funds leave your available balance now and settle later.">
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
            <Field label="Merchant" htmlFor="hold-merchant">
              <input id="hold-merchant" value={merchant} onChange={(e) => setMerchant(e.target.value)} required maxLength={80} />
            </Field>
            <div className="form-row">
              <Field label="Amount" htmlFor="hold-amount">
                <input id="hold-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required />
              </Field>
              <Field label="Currency" htmlFor="hold-currency">
                <select id="hold-currency" value={currency} onChange={(e) => setCurrency(e.target.value as Currency)}>
                  {CURRENCIES.map((c) => <option key={c}>{c}</option>)}
                </select>
              </Field>
            </div>
            <Field label="Expires in (minutes)" htmlFor="hold-minutes" help="The hold is released by itself after this time.">
              <input id="hold-minutes" inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} required />
            </Field>
            <Button variant="primary" size="lg" block loading={busy}>Authorize</Button>
          </form>
          <Notice message={message} />
        </Card>
        <Card title="Your holds">
          {holds.error && !holds.data ? (
            <LoadError error={holds.error} onRetry={holds.reload} />
          ) : !holds.data ? (
            <SkeletonRows />
          ) : holds.data.length ? (
            <ul className="rows holds stagger">{holds.data.map((h) => <HoldRow key={h.id} hold={h} fresh={fresh.has(h.id)} onChange={onChange} />)}</ul>
          ) : (
            <Empty>No holds yet.</Empty>
          )}
        </Card>
      </div>
    </>
  );
}
