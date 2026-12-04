import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTx } from '../../src/server/db.js';
import { ApiError } from '../../src/server/http/errors.js';
import { trialBalance } from '../../src/server/services/admin.js';
import { authorizeHold, captureHold, expireHolds, releaseHold } from '../../src/server/services/holds.js';
import { limitStatus, setUserLimit } from '../../src/server/services/limits.js';
import { createTransfer, listTransfers } from '../../src/server/services/transfers.js';
import { getBalances, getStatement } from '../../src/server/services/wallets.js';
import { requestWithdrawal, transitionWithdrawal } from '../../src/server/services/withdrawals.js';
import { seedDemoData } from '../../src/server/seed.js';
import { available, createTestDb, dbAvailable, fund, makeUser, type TestDb } from './helpers.js';

const ok = await dbAvailable();

async function balancesOf(db: TestDb, user: string) {
  return (await getBalances(db.pool, user)).find((b) => b.currency === 'USD')!;
}

describe.skipIf(!ok)('wallet services', () => {
  let db: TestDb;
  let alice: string;
  let bob: string;

  beforeAll(async () => {
    db = await createTestDb(10);
    alice = await makeUser(db.pool, 'alice');
    bob = await makeUser(db.pool, 'bob');
    await fund(db.pool, alice, 'USD', 100_000);
    await fund(db.pool, alice, 'EUR', 5_000);
  });
  afterAll(async () => {
    if (!db) return;
    const tb = await trialBalance(db.pool);
    expect(tb.balanced).toBe(true);
    await db.drop();
  });

  describe('transfers', () => {
    it('moves money between wallets and records both sides', async () => {
      const t = await withTx(db.pool, (c) => createTransfer(c, alice, { to: bob, currency: 'USD', amount: 2_500, note: 'lunch' }));
      expect(t.amount).toBe(2_500);
      expect(await available(db.pool, bob, 'USD')).toBe(2_500);
      const bobView = await listTransfers(db.pool, bob);
      expect(bobView[0]).toMatchObject({ direction: 'received', note: 'lunch' });
    });

    it('finds the recipient by handle', async () => {
      const handle = (await db.pool.query('SELECT handle FROM users WHERE id = $1', [bob])).rows[0].handle;
      await withTx(db.pool, (c) => createTransfer(c, alice, { to: `@${handle}`, currency: 'USD', amount: 100 }));
      expect(await available(db.pool, bob, 'USD')).toBe(2_600);
    });

    it('rejects insufficient funds, self transfers and unknown recipients', async () => {
      await expect(withTx(db.pool, (c) => createTransfer(c, bob, { to: alice, currency: 'EUR', amount: 1 }))).rejects.toMatchObject({
        code: 'insufficient_funds',
        status: 422,
      });
      await expect(withTx(db.pool, (c) => createTransfer(c, alice, { to: alice, currency: 'USD', amount: 1 }))).rejects.toMatchObject({
        code: 'same_account',
      });
      await expect(withTx(db.pool, (c) => createTransfer(c, alice, { to: 'nobody_here', currency: 'USD', amount: 1 }))).rejects.toMatchObject({
        code: 'not_found',
      });
    });

    it('keeps currencies separate', async () => {
      const before = await available(db.pool, bob, 'EUR');
      await withTx(db.pool, (c) => createTransfer(c, alice, { to: bob, currency: 'EUR', amount: 1_000 }));
      expect(await available(db.pool, bob, 'EUR')).toBe(before + 1_000);
      expect(await available(db.pool, alice, 'EUR')).toBe(4_000);
    });
  });

  describe('holds', () => {
    it('authorize moves funds from available to on hold', async () => {
      const before = await balancesOf(db, alice);
      const h = await withTx(db.pool, (c) => authorizeHold(c, alice, { currency: 'USD', amount: 10_000, merchant: 'Hotel', expiresInSeconds: 600 }));
      const after = await balancesOf(db, alice);
      expect(h.status).toBe('authorized');
      expect(after.available).toBe(before.available - 10_000);
      expect(after.on_hold).toBe(before.on_hold + 10_000);
      expect(after.total).toBe(before.total);
    });

    it('partial capture pays the merchant and returns the rest', async () => {
      const h = await withTx(db.pool, (c) => authorizeHold(c, alice, { currency: 'USD', amount: 8_000, merchant: 'Fuel', expiresInSeconds: 600 }));
      const before = await balancesOf(db, alice);
      const r = await withTx(db.pool, (c) => captureHold(c, alice, h.id, 5_250));
      expect(r.ok).toBe(true);
      expect(r.hold).toMatchObject({ status: 'captured', captured_amount: 5_250, released_amount: 2_750 });
      const after = await balancesOf(db, alice);
      expect(after.on_hold).toBe(before.on_hold - 8_000);
      expect(after.available).toBe(before.available + 2_750);
      expect(after.total).toBe(before.total - 5_250);
    });

    it('full capture by default, and a second capture is refused', async () => {
      const h = await withTx(db.pool, (c) => authorizeHold(c, alice, { currency: 'USD', amount: 1_000, merchant: 'Cafe', expiresInSeconds: 600 }));
      const r = await withTx(db.pool, (c) => captureHold(c, alice, h.id));
      expect(r.hold.captured_amount).toBe(1_000);
      await expect(withTx(db.pool, (c) => captureHold(c, alice, h.id, 1))).rejects.toMatchObject({ code: 'hold_not_authorized', status: 409 });
    });

    it('refuses to capture more than authorized, and hides other users holds', async () => {
      const h = await withTx(db.pool, (c) => authorizeHold(c, alice, { currency: 'USD', amount: 1_000, merchant: 'Shop', expiresInSeconds: 600 }));
      await expect(withTx(db.pool, (c) => captureHold(c, alice, h.id, 1_001))).rejects.toMatchObject({ status: 400 });
      await expect(withTx(db.pool, (c) => captureHold(c, bob, h.id))).rejects.toMatchObject({ status: 404 });
      const released = await withTx(db.pool, (c) => releaseHold(c, alice, h.id));
      expect(released).toMatchObject({ status: 'released', released_amount: 1_000 });
    });

    it('expired holds are released by the sweeper and cannot be captured', async () => {
      const before = await balancesOf(db, alice);
      const h = await withTx(db.pool, (c) => authorizeHold(c, alice, { currency: 'USD', amount: 3_000, merchant: 'Gas', expiresInSeconds: 1 }));
      const h2 = await withTx(db.pool, (c) => authorizeHold(c, alice, { currency: 'USD', amount: 700, merchant: 'Gas', expiresInSeconds: 1 }));
      await db.pool.query(`UPDATE holds SET expires_at = now() - interval '1 second' WHERE id = ANY($1)`, [[h.id, h2.id]]);

      const r = await withTx(db.pool, (c) => captureHold(c, alice, h2.id));
      expect(r).toMatchObject({ ok: false, reason: 'expired' });
      expect(r.hold.status).toBe('expired');

      const swept = await expireHolds(db.pool);
      expect(swept.map((x) => x.id)).toEqual([h.id]);
      expect(await expireHolds(db.pool)).toEqual([]);
      expect(await balancesOf(db, alice)).toEqual(before);
    });
  });

  describe('withdrawals', () => {
    it('holds funds while pending and pays out on approve + pay', async () => {
      const before = await balancesOf(db, alice);
      const w = await withTx(db.pool, (c) => requestWithdrawal(c, alice, { currency: 'USD', amount: 4_000, destination: 'Checking 1' }));
      let mid = await balancesOf(db, alice);
      expect(mid.available).toBe(before.available - 4_000);
      expect(mid.pending_withdrawals).toBe(before.pending_withdrawals + 4_000);

      await expect(withTx(db.pool, (c) => transitionWithdrawal(c, w.id, 'pay'))).rejects.toMatchObject({ code: 'invalid_transition' });
      await withTx(db.pool, (c) => transitionWithdrawal(c, w.id, 'approve'));
      mid = await balancesOf(db, alice);
      expect(mid.pending_withdrawals).toBe(before.pending_withdrawals + 4_000);
      const paid = await withTx(db.pool, (c) => transitionWithdrawal(c, w.id, 'pay'));
      expect(paid.status).toBe('paid');
      const after = await balancesOf(db, alice);
      expect(after.pending_withdrawals).toBe(before.pending_withdrawals);
      expect(after.total).toBe(before.total - 4_000);
      await expect(withTx(db.pool, (c) => transitionWithdrawal(c, w.id, 'reject', 'late'))).rejects.toBeInstanceOf(ApiError);
    });

    it('returns funds on reject', async () => {
      const before = await balancesOf(db, alice);
      const w = await withTx(db.pool, (c) => requestWithdrawal(c, alice, { currency: 'USD', amount: 1_500, destination: 'Checking 1' }));
      const rejected = await withTx(db.pool, (c) => transitionWithdrawal(c, w.id, 'reject', 'Name mismatch'));
      expect(rejected).toMatchObject({ status: 'rejected', reason: 'Name mismatch' });
      expect(await balancesOf(db, alice)).toEqual(before);
    });
  });

  describe('limits', () => {
    it('enforces per transaction and daily limits, with per user overrides', async () => {
      const carol = await makeUser(db.pool, 'carol');
      await fund(db.pool, carol, 'USD', 50_000);
      await withTx(db.pool, (c) => setUserLimit(c, carol, 'USD', 'transfer', { per_txn_max: 10_000, daily_max: 15_000 }));

      await expect(withTx(db.pool, (c) => createTransfer(c, carol, { to: bob, currency: 'USD', amount: 10_001 }))).rejects.toMatchObject({
        code: 'limit_exceeded',
        details: { limit: 'per_transaction' },
      });
      await withTx(db.pool, (c) => createTransfer(c, carol, { to: bob, currency: 'USD', amount: 10_000 }));
      await expect(withTx(db.pool, (c) => createTransfer(c, carol, { to: bob, currency: 'USD', amount: 5_001 }))).rejects.toMatchObject({
        code: 'limit_exceeded',
        details: { limit: 'daily', used_today: 10_000 },
      });
      await withTx(db.pool, (c) => createTransfer(c, carol, { to: bob, currency: 'USD', amount: 5_000 }));
      const status = await limitStatus(db.pool, carol, 'USD', 'transfer');
      expect(status).toMatchObject({ used_today: 15_000, remaining_today: 0 });
    });

    it('rejected withdrawals do not count against the daily limit', async () => {
      const dan = await makeUser(db.pool, 'dan');
      await fund(db.pool, dan, 'USD', 30_000);
      await withTx(db.pool, (c) => setUserLimit(c, dan, 'USD', 'withdrawal', { per_txn_max: 20_000, daily_max: 20_000 }));
      const w = await withTx(db.pool, (c) => requestWithdrawal(c, dan, { currency: 'USD', amount: 20_000, destination: 'X' }));
      await expect(withTx(db.pool, (c) => requestWithdrawal(c, dan, { currency: 'USD', amount: 1, destination: 'X' }))).rejects.toMatchObject({
        code: 'limit_exceeded',
      });
      await withTx(db.pool, (c) => transitionWithdrawal(c, w.id, 'reject', 'test'));
      await withTx(db.pool, (c) => requestWithdrawal(c, dan, { currency: 'USD', amount: 20_000, destination: 'X' }));
    });
  });

  describe('statement', () => {
    it('pages newest first with a running balance', async () => {
      const erin = await makeUser(db.pool, 'erin');
      for (const amount of [1_000, 2_000, 3_000]) await fund(db.pool, erin, 'USD', amount);
      await withTx(db.pool, (c) => createTransfer(c, erin, { to: bob, currency: 'USD', amount: 500 }));

      const p1 = await getStatement(db.pool, erin, 'USD', { limit: 2 });
      expect(p1.balance).toBe(5_500);
      expect(p1.lines.map((l) => [l.amount, l.balance_after])).toEqual([[-500, 5_500], [3_000, 6_000]]);
      expect(p1.next_before).not.toBeNull();
      const p2 = await getStatement(db.pool, erin, 'USD', { limit: 2, before: p1.next_before! });
      expect(p2.lines.map((l) => [l.amount, l.balance_after])).toEqual([[2_000, 3_000], [1_000, 1_000]]);
      expect(p2.next_before).toBeNull();
    });
  });
});

describe.skipIf(!ok)('demo seed', () => {
  let db: TestDb;
  beforeAll(async () => {
    db = await createTestDb(4);
  });
  afterAll(async () => db?.drop());

  it('seeds users and history once, through the ledger, and the books balance', async () => {
    expect(await seedDemoData(db.pool)).toBe(true);
    expect(await seedDemoData(db.pool)).toBe(false);
    const users = await db.pool.query('SELECT count(*)::int AS n FROM users');
    expect(users.rows[0].n).toBe(4);
    const tb = await trialBalance(db.pool);
    expect(tb.balanced).toBe(true);
    const pending = await db.pool.query(`SELECT count(*)::int AS n FROM withdrawals WHERE status = 'requested'`);
    expect(pending.rows[0].n).toBe(1);
  });
});
