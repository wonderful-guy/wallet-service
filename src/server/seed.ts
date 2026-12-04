import { withTx, type Pool } from './db.js';
import { DemoFundingProvider } from './funding/demo.js';
import type { Currency } from './money.js';
import { authorizeHold, captureHold } from './services/holds.js';
import { completeTopup, reserveTopup } from './services/topups.js';
import { createTransfer } from './services/transfers.js';
import { createUser } from './services/users.js';
import { requestWithdrawal, transitionWithdrawal } from './services/withdrawals.js';

// Synthetic people. Any resemblance to real persons is accidental.
export const DEMO_USERS = [
  { handle: 'alice', name: 'Alice Chen' },
  { handle: 'ben', name: 'Ben Okafor' },
  { handle: 'carla', name: 'Carla Ruiz' },
  { handle: 'dev', name: 'Dev Patel' },
] as const;

/**
 * Seeds demo users and a little history, all through the same service
 * functions the API uses, so the ledger is real and the trial balance
 * balances from the first page load. Does nothing if users exist.
 */
export async function seedDemoData(pool: Pool): Promise<boolean> {
  const existing = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM users');
  if (existing.rows[0]!.n > 0) return false;

  const funding = new DemoFundingProvider();
  const ids = await withTx(pool, async (c) => {
    const out: Record<string, string> = {};
    for (const u of DEMO_USERS) out[u.handle] = (await createUser(c, u.handle, u.name)).id;
    return out;
  });
  const id = (handle: string) => ids[handle]!;

  const topup = async (handle: string, currency: Currency, amount: number) => {
    const pending = await withTx(pool, (c) => reserveTopup(c, id(handle), { currency, amount, provider: funding.name }));
    const outcome = await funding.charge({
      amount,
      currency,
      paymentMethod: 'pm_demo_visa',
      idempotencyKey: `seed:${pending.id}`,
      description: 'Seed top-up',
    });
    await withTx(pool, (c) => completeTopup(c, pending.id, outcome));
  };

  await topup('alice', 'USD', 250_000);
  await topup('alice', 'EUR', 80_000);
  await topup('ben', 'USD', 120_000);
  await topup('carla', 'EUR', 150_000);
  await topup('carla', 'USD', 30_000);
  await topup('dev', 'USD', 400_000);

  await withTx(pool, (c) => createTransfer(c, id('alice'), { to: 'ben', currency: 'USD', amount: 4_250, note: 'Tacos on Friday' }));
  await withTx(pool, (c) => createTransfer(c, id('ben'), { to: 'carla', currency: 'USD', amount: 12_000, note: 'Concert tickets' }));
  await withTx(pool, (c) => createTransfer(c, id('carla'), { to: 'alice', currency: 'EUR', amount: 20_000, note: 'Lisbon apartment, my half' }));
  await withTx(pool, (c) => createTransfer(c, id('dev'), { to: 'alice', currency: 'USD', amount: 60_000, note: 'Rent split' }));

  await withTx(pool, (c) =>
    authorizeHold(c, id('alice'), { currency: 'USD', amount: 30_000, merchant: 'Harbor View Hotel', expiresInSeconds: 3 * 24 * 3600 }),
  );
  const fuel = await withTx(pool, (c) =>
    authorizeHold(c, id('dev'), { currency: 'USD', amount: 15_000, merchant: 'Northside Fuel', expiresInSeconds: 3600 }),
  );
  await withTx(pool, (c) => captureHold(c, id('dev'), fuel.id, 6_420));

  await withTx(pool, (c) => requestWithdrawal(c, id('ben'), { currency: 'USD', amount: 25_000, destination: 'Checking ending 4417' }));
  const paid = await withTx(pool, (c) =>
    requestWithdrawal(c, id('dev'), { currency: 'USD', amount: 50_000, destination: 'Savings ending 9032' }),
  );
  await withTx(pool, (c) => transitionWithdrawal(c, paid.id, 'approve'));
  await withTx(pool, (c) => transitionWithdrawal(c, paid.id, 'pay'));
  return true;
}
