import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTx } from '../../src/server/db.js';
import { trialBalance } from '../../src/server/services/admin.js';
import { authorizeHold, captureHold, expireHolds, releaseHold } from '../../src/server/services/holds.js';
import { createTransfer } from '../../src/server/services/transfers.js';
import { getBalances } from '../../src/server/services/wallets.js';
import { available, createTestDb, dbAvailable, fund, makeUser, startServer, type TestDb, type TestServer } from './helpers.js';

const ok = await dbAvailable();

describe.skipIf(!ok)('concurrency', () => {
  let db: TestDb;
  let api: TestServer;

  beforeAll(async () => {
    db = await createTestDb(30);
    api = await startServer(db.pool);
  });
  afterAll(async () => {
    await api?.close();
    await db?.drop();
  });

  it('20 parallel transfers from one wallet never overdraw it', async () => {
    const sender = await makeUser(db.pool, 'sender');
    const receivers = await Promise.all(Array.from({ length: 4 }, () => makeUser(db.pool, 'rcv')));
    await fund(db.pool, sender, 'USD', 10_000); // room for exactly 10 transfers of 1,000

    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) =>
        withTx(db.pool, (c) => createTransfer(c, sender, { to: receivers[i % 4]!, currency: 'USD', amount: 1_000 })),
      ),
    );
    const ok = results.filter((r) => r.status === 'fulfilled').length;
    const failed = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(ok).toBe(10);
    expect(failed).toHaveLength(10);
    for (const f of failed) expect(f.reason).toMatchObject({ code: 'insufficient_funds' });

    expect(await available(db.pool, sender, 'USD')).toBe(0);
    let received = 0;
    for (const r of receivers) received += await available(db.pool, r, 'USD');
    expect(received).toBe(10_000);
    const min = await db.pool.query('SELECT min(balance_after)::bigint AS m FROM ledger_entries WHERE balance_after IS NOT NULL');
    expect(min.rows[0].m).toBeGreaterThanOrEqual(0);
  });

  it('20 parallel transfers over HTTP between two users in both directions do not deadlock', async () => {
    const a = await makeUser(db.pool, 'pa');
    const b = await makeUser(db.pool, 'pb');
    await fund(db.pool, a, 'USD', 5_000);
    await fund(db.pool, b, 'USD', 5_000);
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        api.post('/v1/transfers', { to: i % 2 ? a : b, currency: 'USD', amount: 100 }, { user: i % 2 ? b : a }),
      ),
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    expect((await available(db.pool, a, 'USD')) + (await available(db.pool, b, 'USD'))).toBe(10_000);
  });

  it('parallel retries with one Idempotency-Key create exactly one transfer', async () => {
    const from = await makeUser(db.pool, 'idem');
    const to = await makeUser(db.pool, 'idem_to');
    await fund(db.pool, from, 'USD', 10_000);
    const body = { to, currency: 'USD', amount: 2_500 };

    const burst = await Promise.all(Array.from({ length: 10 }, () => api.post('/v1/transfers', body, { user: from, key: 'same-key' })));
    const created = burst.filter((r) => r.status === 201);
    const inFlight = burst.filter((r) => r.status === 409);
    expect(created.length + inFlight.length).toBe(10);
    expect(created.length).toBeGreaterThanOrEqual(1);
    expect(new Set(created.map((r) => r.body.id)).size).toBe(1);

    // After the dust settles every retry gets the same stored response.
    const later = await api.post('/v1/transfers', body, { user: from, key: 'same-key' });
    expect(later.status).toBe(201);
    expect(later.body.id).toBe(created[0]!.body.id);

    const count = await db.pool.query('SELECT count(*)::int AS n FROM transfers WHERE from_user_id = $1', [from]);
    expect(count.rows[0].n).toBe(1);
    expect(await available(db.pool, from, 'USD')).toBe(7_500);
  });

  it('parallel holds, captures, releases and expiry keep every balance consistent', async () => {
    const user = await makeUser(db.pool, 'holder');
    await fund(db.pool, user, 'USD', 20_000);

    const attempts = await Promise.allSettled(
      Array.from({ length: 15 }, (_, i) =>
        withTx(db.pool, (c) => authorizeHold(c, user, { currency: 'USD', amount: 2_000, merchant: `M${i}`, expiresInSeconds: 600 })),
      ),
    );
    const holds = attempts.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    expect(holds).toHaveLength(10); // 20,000 / 2,000

    // Fight over the same holds: capture and release race, only one wins each.
    const races = await Promise.allSettled(
      holds.flatMap((h, i) => [
        withTx(db.pool, (c) => captureHold(c, user, h.id, 500 + i * 100)),
        withTx(db.pool, (c) => releaseHold(c, user, h.id)),
      ]),
    );
    const winners = races.filter((r) => r.status === 'fulfilled').length;
    expect(winners).toBe(holds.length);

    const rows = await db.pool.query<{ status: string; captured_amount: number; released_amount: number; amount: number }>(
      'SELECT status, captured_amount, released_amount, amount FROM holds WHERE user_id = $1',
      [user],
    );
    const captured = rows.rows.reduce((s, h) => s + h.captured_amount, 0);
    for (const h of rows.rows) expect(h.captured_amount + h.released_amount).toBe(h.amount);

    const usd = (await getBalances(db.pool, user)).find((b) => b.currency === 'USD')!;
    expect(usd.on_hold).toBe(0);
    expect(usd.available).toBe(20_000 - captured);

    // Two sweepers at once never release the same hold twice.
    const late = await withTx(db.pool, (c) => authorizeHold(c, user, { currency: 'USD', amount: 1_000, merchant: 'late', expiresInSeconds: 1 }));
    await db.pool.query(`UPDATE holds SET expires_at = now() - interval '1 second' WHERE id = $1`, [late.id]);
    const [s1, s2] = await Promise.all([expireHolds(db.pool), expireHolds(db.pool)]);
    expect(s1.length + s2.length).toBe(1);

    const tb = await trialBalance(db.pool);
    expect(tb.balanced).toBe(true);
    expect(tb.cached_mismatches).toBe(0);
  });
});
