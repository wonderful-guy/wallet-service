import { useState } from 'react';
import { api } from '../api';
import { useLoad, useSubmit } from '../hooks';
import { useFresh } from '../motion';
import { CURRENCIES, formatMoney, parseMajor, type Currency } from '../money';
import type { Balance, Statement, StatementLine } from '../types';
import { AnimatedMoney, Button, Card, Empty, Field, LoadError, Money, Notice, Pills, Skeleton, SkeletonRows, When } from '../ui';

const SYMBOL: Record<Currency, string> = { USD: '$', EUR: '€' };

function BalanceTile({ b }: { b: Balance }) {
  // Flex weights for the split bar. Each part is a share of the wallet total.
  const parts = [
    { cls: 'm-available', value: b.available },
    { cls: 'm-hold', value: b.on_hold },
    { cls: 'm-pending', value: b.pending_withdrawals },
  ];
  return (
    <div className="kpi balance">
      <div className="kpi-label">
        <span className={`cur-badge ${b.currency.toLowerCase()}`} aria-hidden>{SYMBOL[b.currency]}</span>
        {b.currency} available
      </div>
      <div className="kpi-value big"><AnimatedMoney amount={b.available} currency={b.currency} /></div>
      <div className="meter" aria-hidden>
        {parts.map((p) => p.value > 0 && <span key={p.cls} className={p.cls} style={{ flexGrow: p.value }} />)}
      </div>
      <dl className="kpi-sub">
        <div><dt><span className="dot" style={{ background: '#f59e0b' }} />On hold</dt><dd>{formatMoney(b.on_hold, b.currency)}</dd></div>
        <div><dt><span className="dot" style={{ background: '#8b5cf6' }} />Pending withdrawals</dt><dd>{formatMoney(b.pending_withdrawals, b.currency)}</dd></div>
      </dl>
    </div>
  );
}

export function Balances({ version }: { version: number }) {
  const balances = useLoad(() => api<{ data: Balance[] }>('GET', '/v1/balances').then((r) => r.data), [version]);
  if (balances.error && !balances.data) return <div className="kpis"><LoadError error={balances.error} onRetry={balances.reload} /></div>;
  if (!balances.data) {
    return (
      <div className="kpis" aria-busy="true" aria-label="Loading balances">
        {CURRENCIES.map((c) => (
          <div className="kpi" key={c}>
            <Skeleton width={120} height={12} />
            <div style={{ margin: '14px 0' }}><Skeleton width={170} height={30} /></div>
            <Skeleton height={6} />
            <div style={{ marginTop: 14 }}><Skeleton width="70%" height={12} /></div>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="kpis balances stagger">
      {balances.data.map((b) => <BalanceTile key={b.currency} b={b} />)}
    </div>
  );
}

function TopUp({ onChange }: { onChange: () => void }) {
  const [currency, setCurrency] = useState<Currency>('USD');
  const [amount, setAmount] = useState('100.00');
  const [card, setCard] = useState('pm_demo_visa');
  const { submit, busy, message } = useSubmit();

  return (
    <Card title="Top up" lead="Charge a test card and credit the wallet.">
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
        <div className="form-row">
          <Field label="Amount" htmlFor="topup-amount">
            <input id="topup-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required />
          </Field>
          <Field label="Currency" htmlFor="topup-currency">
            <select id="topup-currency" value={currency} onChange={(e) => setCurrency(e.target.value as Currency)}>
              {CURRENCIES.map((c) => <option key={c}>{c}</option>)}
            </select>
          </Field>
        </div>
        <Field label="Test card" htmlFor="topup-card" help="Pick a failing card to see a decline.">
          <select id="topup-card" value={card} onChange={(e) => setCard(e.target.value)}>
            <option value="pm_demo_visa">Visa ending 4242 (approves)</option>
            <option value="pm_demo_declined">Card that declines</option>
            <option value="pm_demo_insufficient_funds">Card with no funds</option>
          </select>
        </Field>
        <Button variant="primary" size="lg" block loading={busy}>Top up</Button>
      </form>
      <Notice message={message} />
    </Card>
  );
}

function StatementCard({ version }: { version: number }) {
  const [currency, setCurrency] = useState<Currency>('USD');
  const [older, setOlder] = useState<StatementLine[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const page = useLoad(async () => {
    const s = await api<Statement>('GET', `/v1/wallets/${currency}/statement?limit=15`);
    setOlder([]);
    setCursor(s.next_before);
    return s;
  }, [currency, version]);

  const more = async () => {
    if (cursor === null) return;
    setLoadingMore(true);
    try {
      const s = await api<Statement>('GET', `/v1/wallets/${currency}/statement?limit=15&before=${cursor}`);
      setOlder((o) => [...o, ...s.lines]);
      setCursor(s.next_before);
    } finally {
      setLoadingMore(false);
    }
  };
  // The loaded page can lag one render behind the picked currency.
  const current = page.data?.currency === currency ? page.data : null;
  const fresh = useFresh(current ? current.lines.map((l) => l.entry_id) : null, currency);
  const lines = [...(current?.lines ?? []), ...older];

  return (
    <Card
      title="Statement"
      actions={<Pills mode="toggle" small label="Currency" items={CURRENCIES} value={currency} onChange={setCurrency} />}
    >
      {page.error && !current ? (
        <LoadError error={page.error} onRetry={page.reload} />
      ) : !current ? (
        <SkeletonRows rows={5} avatar={false} />
      ) : lines.length === 0 ? (
        <Empty>No activity in {currency} yet.</Empty>
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr><th className="col-date">Date</th><th>Description</th><th className="num">Amount</th><th className="num">Balance</th></tr></thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.entry_id} className={fresh.has(l.entry_id) ? 'fresh' : undefined}>
                  <td className="muted col-date"><When iso={l.created_at} /></td>
                  <td className="wrap">{l.description}<span className="sub-date muted"><When iso={l.created_at} /></span></td>
                  <td className="num"><strong><Money amount={l.amount} currency={currency} signed /></strong></td>
                  <td className="num"><Money amount={l.balance_after} currency={currency} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {current && cursor !== null && (
        <div style={{ marginTop: 12, textAlign: 'center' }}>
          <Button variant="ghost" loading={loadingMore} onClick={() => void more()}>Load older</Button>
        </div>
      )}
    </Card>
  );
}

export function WalletPage({ version, onChange }: { version: number; onChange: () => void }) {
  return (
    <>
      <Balances version={version} />
      <div className="grid stagger">
        <TopUp onChange={onChange} />
        <StatementCard version={version} />
      </div>
    </>
  );
}
