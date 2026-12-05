import { useState } from 'react';
import { api } from '../api';
import { useLoad, useSubmit } from '../hooks';
import { useFresh, useSort } from '../motion';
import { formatMoney } from '../money';
import type { LedgerTxn, TrialBalance, TrialBalanceRow, Withdrawal } from '../types';
import { Button, Card, ConfirmDialog, Empty, Field, Icon, LoadError, Money, Notice, SkeletonRows, SortTh, Status, When } from '../ui';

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
  const [rejecting, setRejecting] = useState<Withdrawal | null>(null);
  const fresh = useFresh(queue.data ? queue.data.map((w) => w.id) : null);

  const act = (w: Withdrawal, action: 'approve' | 'pay' | 'reject') =>
    void submit(async (key) => {
      await api('POST', `/v1/admin/withdrawals/${w.id}/${action}`, { key, ...(action === 'reject' ? { body: { reason } } : {}) });
      onChange();
      return `${action === 'pay' ? 'Paid' : action === 'approve' ? 'Approved' : 'Rejected'} ${formatMoney(w.amount, w.currency)} for ${w.user_name}`;
    });

  return (
    <Card title="Withdrawals to review">
      {queue.error && !queue.data ? (
        <LoadError error={queue.error} onRetry={queue.reload} />
      ) : !queue.data ? (
        <SkeletonRows rows={3} />
      ) : queue.data.length ? (
        <ul className="rows stagger">
          {queue.data.map((w) => (
            <li key={w.id} className={fresh.has(w.id) ? 'fresh' : undefined}>
              <div className="row-main">
                <span className="row-icon out" aria-hidden><Icon name="bank" /></span>
                <div>
                  <div className="row-title">{w.user_name} <Status value={w.status} /></div>
                  <div className="muted small">{w.destination} · <When iso={w.created_at} /></div>
                </div>
              </div>
              <div className="actions">
                <span className="row-amount"><Money amount={w.amount} currency={w.currency} /></span>
                {w.status === 'requested' && <Button variant="primary" size="sm" disabled={busy} onClick={() => act(w, 'approve')}>Approve</Button>}
                {w.status === 'approved' && <Button variant="primary" size="sm" disabled={busy} onClick={() => act(w, 'pay')}>Mark paid</Button>}
                <Button size="sm" disabled={busy} onClick={() => setRejecting(w)}>Reject</Button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <Empty>Nothing waiting.</Empty>
      )}
      <Notice message={message} />
      <ConfirmDialog
        open={rejecting !== null}
        title="Reject this withdrawal?"
        confirmLabel="Reject"
        danger
        onCancel={() => setRejecting(null)}
        onConfirm={() => {
          if (rejecting) act(rejecting, 'reject');
          setRejecting(null);
        }}
      >
        {rejecting && <p>{formatMoney(rejecting.amount, rejecting.currency)} goes back to {rejecting.user_name}. They will see the reason.</p>}
        <Field label="Reject reason" htmlFor="reject-reason">
          <input id="reject-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
        </Field>
      </ConfirmDialog>
    </Card>
  );
}

const accountName = (r: TrialBalanceRow) => `${r.user_handle ? `@${r.user_handle} ${r.kind}` : r.kind} ${r.currency}`;
const SORTS = {
  account: accountName,
  debit: (r: TrialBalanceRow) => r.debit_balance,
  credit: (r: TrialBalanceRow) => r.credit_balance,
};

function TrialBalanceCard({ version, onChange }: { version: number; onChange: () => void }) {
  const tb = useLoad(() => api<TrialBalance>('GET', '/v1/admin/trial-balance'), [version]);
  const { submit, busy, message } = useSubmit();
  const data = tb.data;
  const { sorted, key, dir, sortBy } = useSort((data?.rows ?? []).filter((r) => r.debits + r.credits > 0), SORTS);
  return (
    <Card
      title="Trial balance"
      actions={
        <Button
          size="sm"
          loading={busy}
          onClick={() =>
            void submit(async (key) => {
              const r = await api<{ expired: number }>('POST', '/v1/admin/holds/expire', { key });
              onChange();
              return `Expired ${r.expired} overdue hold(s)`;
            })
          }
        >
          Expire overdue holds
        </Button>
      }
    >
      <Notice message={message} />
      {tb.error && !data && <LoadError error={tb.error} onRetry={tb.reload} />}
      {!data && !tb.error && <SkeletonRows rows={6} avatar={false} />}
      {data && (
        <>
          <p className={`notice banner ${data.balanced ? 'ok' : 'error'}`} role="status">
            <Icon name={data.balanced ? 'check' : 'alert'} />
            <span>
              {data.balanced
                ? 'Balanced. Debits equal credits in every currency and every cached balance matches its entries.'
                : `Out of balance. ${data.cached_mismatches} cached balance mismatch(es).`}
            </span>
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <SortTh label="Account" active={key === 'account'} dir={dir} onSort={() => sortBy('account')} />
                  <th className="col-opt">Normal</th>
                  <SortTh num label="Debit" active={key === 'debit'} dir={dir} onSort={() => sortBy('debit')} />
                  <SortTh num label="Credit" active={key === 'credit'} dir={dir} onSort={() => sortBy('credit')} />
                </tr>
              </thead>
              <tbody>
                {sorted.map((r) => (
                  <tr key={r.account_id} className={r.cached_matches ? '' : 'bad'}>
                    <td><code>{accountName(r)}</code></td>
                    <td className="muted cap col-opt">{r.normal_side}</td>
                    <td className="num">{r.debit_balance ? formatMoney(r.debit_balance, r.currency) : ''}</td>
                    <td className="num">{r.credit_balance ? formatMoney(r.credit_balance, r.currency) : ''}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                {data.totals.map((t) => (
                  <tr key={t.currency}>
                    <th>Total {t.currency}</th>
                    <th className="col-opt"><Status value={t.balanced ? 'balanced' : 'off'} /></th>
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
  const fresh = useFresh(txns.data ? txns.data.map((t) => t.id) : null);
  return (
    <Card title="Journal (latest ledger transactions)">
      {txns.error && !txns.data ? (
        <LoadError error={txns.error} onRetry={txns.reload} />
      ) : !txns.data ? (
        <SkeletonRows rows={4} avatar={false} />
      ) : txns.data.length ? (
        <ul className="journal stagger">
          {txns.data.map((t) => (
            <li key={t.id} className={fresh.has(t.id) ? 'fresh' : undefined}>
              <div className="journal-head">
                <span className="journal-id">#{t.id}</span>
                <strong>{t.description}</strong>
                <span className="muted"><When iso={t.created_at} /></span>
              </div>
              <div className="journal-scroll">
                <table className="entries">
                  <tbody>
                    {t.entries.map((e, i) => (
                      <tr key={i}>
                        <td><code>{e.account_code.replace(/^user:[0-9a-f-]+:/, 'user:')}</code></td>
                        <td className="num">{e.direction === 'debit' ? formatMoney(e.amount, e.currency) : ''}</td>
                        <td className="num muted">{e.direction === 'credit' ? formatMoney(e.amount, e.currency) : ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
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
    <div className="grid admin stagger">
      <WithdrawalQueue version={version} onChange={onChange} />
      <TrialBalanceCard version={version} onChange={onChange} />
      <Journal version={version} />
    </div>
  );
}
