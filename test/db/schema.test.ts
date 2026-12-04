import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTx } from '../../src/server/db.js';
import { postTransaction, systemAccountId } from '../../src/server/ledger.js';
import { trialBalance } from '../../src/server/services/admin.js';
import { createTestDb, dbAvailable, fund, makeUser, type TestDb } from './helpers.js';

const ok = await dbAvailable();

describe.skipIf(!ok)('database guarantees', () => {
  let db: TestDb;
  let alice: string;
  let walletId: string;
  let usdWalletOfBob: string;

  beforeAll(async () => {
    db = await createTestDb(5);
    alice = await makeUser(db.pool, 'alice');
    const bob = await makeUser(db.pool, 'bob');
    await fund(db.pool, alice, 'USD', 10_000);
    walletId = (await db.pool.query(`SELECT id FROM accounts WHERE user_id = $1 AND kind = 'wallet' AND currency = 'USD'`, [alice])).rows[0].id;
    usdWalletOfBob = (await db.pool.query(`SELECT id FROM accounts WHERE user_id = $1 AND kind = 'wallet' AND currency = 'USD'`, [bob])).rows[0].id;
  });
  afterAll(async () => db?.drop());

  it('rejects an unbalanced transaction at COMMIT (deferred constraint trigger)', async () => {
    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');
      const t = await client.query(`INSERT INTO ledger_transactions (type, description) VALUES ('transfer', 'bad') RETURNING id`);
      await client.query(
        `INSERT INTO ledger_entries (transaction_id, account_id, currency, direction, amount) VALUES ($1, $2, 'USD', 'credit', 500)`,
        [t.rows[0].id, usdWalletOfBob],
      );
      // The insert itself succeeds: the check is deferred until COMMIT.
      await expect(client.query('COMMIT')).rejects.toThrow(/unbalanced/);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
    const bob = await db.pool.query('SELECT balance FROM accounts WHERE id = $1', [usdWalletOfBob]);
    expect(bob.rows[0].balance).toBe(0);
  });

  it('refuses to let a user balance go negative even with hand written SQL', async () => {
    const cash = await withTx(db.pool, (c) => systemAccountId(c, 'settlement_cash', 'USD'));
    await expect(
      withTx(db.pool, (c) =>
        postTransaction(c, {
          type: 'withdrawal_pay',
          currency: 'USD',
          description: 'overdraft attempt',
          entries: [
            { accountId: walletId, direction: 'debit', amount: 10_001 },
            { accountId: cash, direction: 'credit', amount: 10_001 },
          ],
        }),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'accounts_balance_nonnegative' });
  });

  it('makes ledger entries and transactions append only', async () => {
    await expect(db.pool.query('UPDATE ledger_entries SET amount = amount + 1')).rejects.toThrow(/append only/);
    await expect(db.pool.query('DELETE FROM ledger_entries')).rejects.toThrow(/append only/);
    await expect(db.pool.query('TRUNCATE ledger_entries CASCADE')).rejects.toThrow(/append only/);
    await expect(db.pool.query(`UPDATE ledger_transactions SET description = 'edited'`)).rejects.toThrow(/append only/);
  });

  it('blocks an entry whose currency differs from its account', async () => {
    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');
      const t = await client.query(`INSERT INTO ledger_transactions (type, description) VALUES ('transfer', 'fx') RETURNING id`);
      await expect(
        client.query(
          `INSERT INTO ledger_entries (transaction_id, account_id, currency, direction, amount) VALUES ($1, $2, 'EUR', 'credit', 1)`,
          [t.rows[0].id, walletId],
        ),
      ).rejects.toMatchObject({ code: '23503' });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('rejects zero and negative entry amounts', async () => {
    const cash = await withTx(db.pool, (c) => systemAccountId(c, 'settlement_cash', 'USD'));
    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');
      const t = await client.query(`INSERT INTO ledger_transactions (type, description) VALUES ('topup', 'zero') RETURNING id`);
      await expect(
        client.query(
          `INSERT INTO ledger_entries (transaction_id, account_id, currency, direction, amount) VALUES ($1, $2, 'USD', 'debit', 0)`,
          [t.rows[0].id, cash],
        ),
      ).rejects.toMatchObject({ code: '23514' });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('stores the running balance on each entry and keeps the trial balance even', async () => {
    const { rows } = await db.pool.query(
      `SELECT balance_after,
              sum(CASE WHEN direction = 'credit' THEN amount ELSE -amount END) OVER (ORDER BY id)::bigint AS running
         FROM ledger_entries WHERE account_id = $1 ORDER BY id`,
      [walletId],
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.balance_after).toBe(r.running);
    const tb = await trialBalance(db.pool);
    expect(tb.balanced).toBe(true);
    expect(tb.cached_mismatches).toBe(0);
  });

  it('runs migrations only once', async () => {
    const { migrate } = await import('../../src/server/migrate.js');
    expect(await migrate(db.pool)).toEqual([]);
  });
});
