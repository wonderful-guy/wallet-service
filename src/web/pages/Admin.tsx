import { useState } from 'react';
import { api } from '../api';
import { useLoad, useSubmit } from '../hooks';
import { formatMoney } from '../money';
import type { LedgerTxn, TrialBalance, Withdrawal } from '../types';
import { Card, Empty, Money, Notice, Status, When } from '../ui';

function WithdrawalQueue({ version, onChange }: { version: number; onChange: () => void }) {
  const queue = useLoad(
    async () => {
      const [requested, approved] = await Promise.all([
        api<{ data: Withdrawal[] }>('GET', '/v1/admin/withdrawals?status=requested'),
        api<{ data: Withdrawal[] }>('GET', '/v1/admin/withdrawals?status=approved'),
      ]);
      return [...requested.data, ...approved.data];
    },
    [version],
  );
  const { submit, busy, message } = useSubmit();
  const [reason, setReason] = useState('Bank details could not be verified');

  const act = (w: Withdrawal, action: 'approve' | 'pay' | 'reject') =>
    void submit(async (key) => {
      await api('POST', `/v1/admin/withdrawals/${w.id}/${action}`, { key, ...(action === 'reject' ? { body: { reason } } : {}) });
      onChange();
      return `${action === 'pay' ? 'Paid' : action === 'approve' ? 'Approved' : 'Rejected'} ${formatMoney(w.amount, w.currency)} for ${w.user_name}`;
    });

  return (
    <Card title="Withdrawals to review">
      {queue.data?.length ? (
        <>
          <label className="small">Reject reason
            <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
          </label>
          <ul className="rows">
            {queue.data.map((w) => (
              <li key={w.id}>
                <div>
                  <strong>{w.user_name}</strong> <Status value={w.status} />
                  <div className="muted small">{w.destination} · <When iso={w.created_at} /></div>
                </div>
                <div className="actions">
                  <Money amount={w.amount} currency={w.currency} />
                  {w.status === 'requested' && <button disabled={busy} onClick={() => act(w, 'approve')}>Approve</button>}
                  {w.status === 'approved' && <button disabled={busy} onClick={() => act(w, 'pay')}>Mark paid</button>}
                  <button className="secondary" disabled={busy} onClick={() => act(w, 'reject')}>Reject</button>
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <Empty>Nothing waiting.</Empty>
      )}
      <Notice message={message} />
    </Card>
  );
}

function TrialBalanceCard({ version, onChange }: { version: number; onChange: () => void }) {
  const tb = useLoad(() => api<TrialBalance>('GET', '/v1/admin/trial-balance'), [version]);
  const { submit, busy, message } = useSubmit();
  const data = tb.data;
  return (
    <Card
      title="Trial balance"
      actions={
        <button
          className="secondary"
          disabled={busy}
          onClick={() =>
            void submit(async (key) => {
              const r = await api<{ expired: number }>('POST', '/v1/admin/holds/expire', { key });
              onChange();
              return `Expired ${r.expired} overdue hold(s)`;
            })
          }
        >
          Expire overdue holds
        </button>
      }
    >
      <Notice message={message} />
      {data && (
        <>
          <p className={data.balanced ? 'notice ok' : 'notice error'}>
            {data.balanced
              ? 'Balanced. Debits equal credits in every currency and every cached balance matches its entries.'
              : `Out of balance. ${data.cached_mismatches} cached balance mismatch(es).`}
          </p>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Account</th><th>Normal</th><th className="num">Debit</th><th className="num">Credit</th></tr></thead>
              <tbody>
                {data.rows.filter((r) => r.debits + r.credits > 0).map((r) => (
                  <tr key={r.account_id} className={r.cached_matches ? '' : 'bad'}>
                    <td><code>{r.user_handle ? `@${r.user_handle} ${r.kind}` : r.kind} {r.currency}</code></td>
                    <td>{r.normal_side}</td>
                    <td className="num">{r.debit_balance ? formatMoney(r.debit_balance, r.currency) : ''}</td>
                    <td className="num">{r.credit_balance ? formatMoney(r.credit_balance, r.currency) : ''}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                {data.totals.map((t) => (
                  <tr key={t.currency}>
                    <th>Total {t.currency}</th>
                    <th>{t.balanced ? 'balanced' : 'OFF'}</th>
                    <th className="num">{formatMoney(t.debit_balances, t.currency)}</th>
                    <th className="num">{formatMoney(t.credit_balances, t.currency)}</th>
                  </tr>
                ))}
              </tfoot>
            </table>
          </div>
        </>
      )}
    </Card>
  );
}

function Journal({ version }: { version: number }) {
  const txns = useLoad(() => api<{ data: LedgerTxn[] }>('GET', '/v1/admin/transactions?limit=15').then((r) => r.data), [version]);
  return (
    <Card title="Journal (latest ledger transactions)">
      {txns.data?.length ? (
        <ul className="journal table-wrap">
          {txns.data.map((t) => (
            <li key={t.id}>
              <div className="small"><strong>#{t.id}</strong> {t.description} <span className="muted">· <When iso={t.created_at} /></span></div>
              <table className="entries">
                <tbody>
                  {t.entries.map((e, i) => (
                    <tr key={i}>
                      <td><code>{e.account_code.replace(/^user:[0-9a-f-]+:/, 'user:')}</code></td>
                      <td className="num">{e.direction === 'debit' ? formatMoney(e.amount, e.currency) : ''}</td>
                      <td className="num">{e.direction === 'credit' ? formatMoney(e.amount, e.currency) : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </li>
          ))}
        </ul>
      ) : (
        <Empty>No transactions.</Empty>
      )}
    </Card>
  );
}

export function AdminPage({ version, onChange }: { version: number; onChange: () => void }) {
  return (
    <div className="grid admin">
      <WithdrawalQueue version={version} onChange={onChange} />
      <TrialBalanceCard version={version} onChange={onChange} />
      <Journal version={version} />
    </div>
  );
}
