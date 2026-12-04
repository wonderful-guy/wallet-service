import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChargeRequest, ChargeResult, FundingProvider } from '../../src/server/funding/provider.js';
import { available, createTestDb, dbAvailable, fund, makeUser, startServer, type TestDb, type TestServer } from './helpers.js';

const ok = await dbAvailable();

/** Records charges and can be told to fail, to test the top-up flow. */
class RecordingProvider implements FundingProvider {
  readonly name = 'recording';
  calls: ChargeRequest[] = [];
  mode: 'ok' | 'decline' | 'throw' = 'ok';
  async charge(req: ChargeRequest): Promise<ChargeResult> {
    this.calls.push(req);
    if (this.mode === 'throw') throw new Error('socket hang up');
    if (this.mode === 'decline') return { status: 'failed', reason: 'do_not_honor', reference: 'ch_declined' };
    return { status: 'succeeded', reference: `ch_${this.calls.length}` };
  }
}

describe.skipIf(!ok)('HTTP API', () => {
  let db: TestDb;
  let api: TestServer;
  let provider: RecordingProvider;
  let alice: string;
  let bob: string;

  beforeAll(async () => {
    db = await createTestDb(10);
    provider = new RecordingProvider();
    api = await startServer(db.pool, provider);
    alice = await makeUser(db.pool, 'alice');
    bob = await makeUser(db.pool, 'bob');
    await fund(db.pool, alice, 'USD', 50_000);
  });
  afterAll(async () => {
    await api?.close();
    await db?.drop();
  });

  it('GET /health reports the database and provider', async () => {
    const r = await api.get('/health');
    expect(r).toEqual({ status: 200, body: { status: 'ok', database: 'up', funding_provider: 'recording' } });
  });

  it('requires a known X-User-Id on user routes', async () => {
    expect((await api.get('/v1/me')).status).toBe(401);
    expect((await api.get('/v1/me', { user: '00000000-0000-0000-0000-000000000000' })).status).toBe(401);
    const me = await api.get('/v1/me', { user: alice });
    expect(me.status).toBe(200);
    expect(me.body.balances.find((b: { currency: string }) => b.currency === 'USD').available).toBe(50_000);
  });

  it('requires an Idempotency-Key on every POST', async () => {
    const r = await api.post('/v1/transfers', { to: bob, currency: 'USD', amount: 100 }, { user: alice, key: null });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('idempotency_key_required');
    const admin = await api.post('/v1/admin/holds/expire', undefined, { key: null });
    expect(admin.status).toBe(400);
  });

  it('replays the stored response for a retried request and moves money once', async () => {
    const body = { to: bob, currency: 'USD', amount: 1_200, note: 'retry me' };
    const first = await api.post('/v1/transfers', body, { user: alice, key: 'transfer-1' });
    const second = await api.post('/v1/transfers', body, { user: alice, key: 'transfer-1' });
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body).toEqual(first.body);
    expect(second.headers.get('idempotent-replayed')).toBe('true');
    expect(first.headers.get('idempotent-replayed')).toBeNull();
    expect(await available(db.pool, bob, 'USD')).toBe(1_200);
  });

  it('treats JSON with reordered keys as the same request', async () => {
    const a = await api.post('/v1/transfers', { to: bob, currency: 'USD', amount: 10 }, { user: alice, key: 'order-1' });
    const b = await api.post('/v1/transfers', { amount: 10, currency: 'USD', to: bob }, { user: alice, key: 'order-1' });
    expect(b.body.id).toBe(a.body.id);
  });

  it('returns 422 when a key is reused with a different body or path', async () => {
    await api.post('/v1/transfers', { to: bob, currency: 'USD', amount: 300 }, { user: alice, key: 'reuse-1' });
    const r = await api.post('/v1/transfers', { to: bob, currency: 'USD', amount: 301 }, { user: alice, key: 'reuse-1' });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('idempotency_key_reused');
    const other = await api.post('/v1/withdrawals', { currency: 'USD', amount: 300, destination: 'x' }, { user: alice, key: 'reuse-1' });
    expect(other.status).toBe(422);
  });

  it('returns 409 while a request with the same key is in flight', async () => {
    const body = { to: bob, currency: 'USD', amount: 1 };
    const { requestHash } = await import('../../src/server/idempotency.js');
    await db.pool.query(
      `INSERT INTO idempotency_keys (actor, key, method, path, request_hash, status, locked_until)
       VALUES ($1, 'busy-1', 'POST', '/v1/transfers', $2, 'in_flight', now() + interval '1 minute')`,
      [`user:${alice}`, requestHash('POST', '/v1/transfers', body)],
    );
    const r = await api.post('/v1/transfers', body, { user: alice, key: 'busy-1' });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('request_in_progress');
  });

  it('takes over a stale in-flight key whose owner died', async () => {
    const body = { to: bob, currency: 'USD', amount: 5 };
    const { requestHash } = await import('../../src/server/idempotency.js');
    await db.pool.query(
      `INSERT INTO idempotency_keys (actor, key, method, path, request_hash, status, locked_until)
       VALUES ($1, 'stale-1', 'POST', '/v1/transfers', $2, 'in_flight', now() - interval '1 second')`,
      [`user:${alice}`, requestHash('POST', '/v1/transfers', body)],
    );
    const r = await api.post('/v1/transfers', body, { user: alice, key: 'stale-1' });
    expect(r.status).toBe(201);
  });

  it('scopes keys per user', async () => {
    await fund(db.pool, bob, 'USD', 1_000);
    const a = await api.post('/v1/transfers', { to: alice, currency: 'USD', amount: 1 }, { user: bob, key: 'shared-key' });
    const b = await api.post('/v1/transfers', { to: bob, currency: 'USD', amount: 1 }, { user: alice, key: 'shared-key' });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(a.body.id).not.toBe(b.body.id);
  });

  it('stores business errors and replays them, but releases the key on validation errors', async () => {
    const tooMuch = { to: bob, currency: 'EUR', amount: 1 };
    const r1 = await api.post('/v1/transfers', tooMuch, { user: alice, key: 'biz-err' });
    expect(r1.status).toBe(422);
    expect(r1.body.error.code).toBe('insufficient_funds');
    const r2 = await api.post('/v1/transfers', tooMuch, { user: alice, key: 'biz-err' });
    expect(r2.headers.get('idempotent-replayed')).toBe('true');

    const bad = await api.post('/v1/transfers', { to: bob, currency: 'GBP', amount: 1 }, { user: alice, key: 'val-err' });
    expect(bad.status).toBe(400);
    const fixed = await api.post('/v1/transfers', { to: bob, currency: 'USD', amount: 1 }, { user: alice, key: 'val-err' });
    expect(fixed.status).toBe(201);
  });

  it('validates amounts as positive integers in minor units', async () => {
    for (const amount of [0, -5, 10.5, '100', 2_000_000_000]) {
      const r = await api.post('/v1/transfers', { to: bob, currency: 'USD', amount }, { user: alice });
      expect(r.status, `amount ${String(amount)}`).toBe(400);
    }
    const res = await fetch(`${api.url}/v1/transfers`, {
      method: 'POST',
      headers: { 'x-user-id': alice, 'idempotency-key': 'bad-json' },
      body: '{not json',
    });
    expect(res.status).toBe(400);
  });

  it('tops up through the provider and forwards a stable idempotency key', async () => {
    provider.calls = [];
    const r = await api.post('/v1/topups', { currency: 'EUR', amount: 7_500 }, { user: bob, key: 'top-1' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: 'succeeded', provider_ref: 'ch_1', amount: 7_500 });
    expect(provider.calls[0]!.idempotencyKey).toBe(`wallet-topup:user:${bob}:top-1`);
    await api.post('/v1/topups', { currency: 'EUR', amount: 7_500 }, { user: bob, key: 'top-1' });
    expect(provider.calls).toHaveLength(1);
    expect(await available(db.pool, bob, 'EUR')).toBe(7_500);
  });

  it('a declined card returns 402 and moves no money', async () => {
    provider.mode = 'decline';
    const r = await api.post('/v1/topups', { currency: 'EUR', amount: 1_000 }, { user: bob });
    provider.mode = 'ok';
    expect(r.status).toBe(402);
    expect(r.body.error.code).toBe('card_declined');
    expect(r.body.error.details.topup.status).toBe('failed');
    expect(await available(db.pool, bob, 'EUR')).toBe(7_500);
  });

  it('a provider outage returns 502 and the same key can be retried', async () => {
    provider.mode = 'throw';
    const r = await api.post('/v1/topups', { currency: 'EUR', amount: 500 }, { user: bob, key: 'outage-1' });
    expect(r.status).toBe(502);
    provider.mode = 'ok';
    const retry = await api.post('/v1/topups', { currency: 'EUR', amount: 500 }, { user: bob, key: 'outage-1' });
    expect(retry.status).toBe(201);
    expect(await available(db.pool, bob, 'EUR')).toBe(8_000);
  });

  it('runs a hold through authorize, partial capture and shows it in the statement', async () => {
    const h = await api.post('/v1/holds', { currency: 'USD', amount: 4_000, merchant: 'Hotel', expires_in_seconds: 600 }, { user: alice });
    expect(h.status).toBe(201);
    const cap = await api.post(`/v1/holds/${h.body.id}/capture`, { amount: 3_100 }, { user: alice });
    expect(cap.status).toBe(200);
    expect(cap.body).toMatchObject({ status: 'captured', captured_amount: 3_100, released_amount: 900 });
    const again = await api.post(`/v1/holds/${h.body.id}/release`, undefined, { user: alice });
    expect(again.status).toBe(409);
    const st = await api.get('/v1/wallets/usd/statement?limit=2', { user: alice });
    expect(st.status).toBe(200);
    expect(st.body.lines[0]).toMatchObject({ type: 'hold_capture', amount: 900 });
    expect(st.body.lines[1]).toMatchObject({ type: 'hold_authorize', amount: -4_000 });
  });

  it('capturing an expired hold returns 409 hold_expired and releases the funds', async () => {
    const before = await available(db.pool, alice, 'USD');
    const h = await api.post('/v1/holds', { currency: 'USD', amount: 2_000, merchant: 'Pump', expires_in_seconds: 60 }, { user: alice });
    await db.pool.query(`UPDATE holds SET expires_at = now() - interval '1 second' WHERE id = $1`, [h.body.id]);
    const r = await api.post(`/v1/holds/${h.body.id}/capture`, {}, { user: alice });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('hold_expired');
    expect(await available(db.pool, alice, 'USD')).toBe(before);
  });

  it('admin flow: list, approve, pay, reject with a reason', async () => {
    const w1 = await api.post('/v1/withdrawals', { currency: 'USD', amount: 2_000, destination: 'Checking 9' }, { user: alice });
    const w2 = await api.post('/v1/withdrawals', { currency: 'USD', amount: 1_000, destination: 'Checking 9' }, { user: alice });
    const queue = await api.get('/v1/admin/withdrawals?status=requested');
    expect(queue.body.data.map((w: { id: string }) => w.id)).toEqual(expect.arrayContaining([w1.body.id, w2.body.id]));

    expect((await api.post(`/v1/admin/withdrawals/${w1.body.id}/approve`, {})).body.status).toBe('approved');
    expect((await api.post(`/v1/admin/withdrawals/${w1.body.id}/pay`, {})).body.status).toBe('paid');
    expect((await api.post(`/v1/admin/withdrawals/${w2.body.id}/reject`, {})).status).toBe(400);
    const rej = await api.post(`/v1/admin/withdrawals/${w2.body.id}/reject`, { reason: 'Closed account' });
    expect(rej.body).toMatchObject({ status: 'rejected', reason: 'Closed account' });
    expect((await api.post(`/v1/admin/withdrawals/${w2.body.id}/approve`, {})).status).toBe(409);
  });

  it('admin can change a user limit and the API enforces it', async () => {
    const put = await fetch(`${api.url}/v1/admin/users/${alice}/limits`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ currency: 'USD', kind: 'hold', per_txn_max: 500, daily_max: 100_000 }),
    });
    expect(put.status).toBe(200);
    const r = await api.post('/v1/holds', { currency: 'USD', amount: 501, merchant: 'X' }, { user: alice });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('limit_exceeded');
  });

  it('trial balance is balanced after everything above', async () => {
    const tb = await api.get('/v1/admin/trial-balance');
    expect(tb.body.balanced).toBe(true);
    expect(tb.body.totals.every((t: { debit_balances: number; credit_balances: number }) => t.debit_balances === t.credit_balances)).toBe(true);
    const txns = await api.get('/v1/admin/transactions?limit=5');
    expect(txns.body.data).toHaveLength(5);
    for (const t of txns.body.data) {
      const net = t.entries.reduce((s: number, e: { direction: string; amount: number }) => s + (e.direction === 'debit' ? e.amount : -e.amount), 0);
      expect(net).toBe(0);
    }
  });

  it('serves the OpenAPI spec and the docs page, and 404s unknown routes', async () => {
    const spec = await api.get('/openapi.json');
    expect(spec.body.openapi).toBe('3.1.0');
    const docs = await fetch(`${api.url}/docs`);
    expect(docs.headers.get('content-type')).toContain('text/html');
    expect(await docs.text()).toContain('/openapi.json');
    expect((await api.get('/v1/nope')).status).toBe(404);
    expect((await fetch(`${api.url}/v1/transfers`, { method: 'PUT' })).status).toBe(405);
  });
});
