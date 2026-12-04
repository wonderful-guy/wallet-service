import { withTx } from '../db.js';
import { CURRENCIES, isCurrency, type Currency } from '../money.js';
import { trialBalance, recentTransactions } from '../services/admin.js';
import { authorizeHold, captureHold, expireHolds, listHolds, releaseHold } from '../services/holds.js';
import { LIMIT_KINDS, limitStatus, setUserLimit, type LimitKind } from '../services/limits.js';
import { completeTopup, failTopup, listTopups, reserveTopup } from '../services/topups.js';
import { createTransfer, listTransfers } from '../services/transfers.js';
import { findUser, listUsers } from '../services/users.js';
import { getBalances, getStatement } from '../services/wallets.js';
import { listWithdrawals, requestWithdrawal, transitionWithdrawal, type WithdrawalAction, type WithdrawalStatus } from '../services/withdrawals.js';
import type { Ctx, RouteDef } from './app.js';
import { ApiError, badRequest, notFound } from './errors.js';
import { Router } from './router.js';
import * as v from './validate.js';

const ok = (body: unknown, status = 200) => ({ status, body });

function pathCurrency(ctx: Ctx): Currency {
  const c = ctx.params.currency?.toUpperCase();
  if (!isCurrency(c)) throw badRequest(`currency must be one of ${CURRENCIES.join(', ')}`);
  return c;
}

function pathId(ctx: Ctx, what: string): string {
  const id = ctx.params.id;
  if (!v.isUuid(id)) throw notFound(what);
  return id;
}

async function topup(ctx: Ctx) {
  const { pool, funding } = ctx.deps;
  const currency = v.currency(ctx.body);
  const amount = v.amount(ctx.body);
  const paymentMethod = v.optionalString(ctx.body, 'payment_method', { max: 100 }) ?? 'pm_demo_visa';

  const pending = await withTx(pool, (c) => reserveTopup(c, ctx.userId, { currency, amount, provider: funding.name }));
  let outcome;
  try {
    outcome = await funding.charge({
      amount,
      currency,
      paymentMethod,
      // Same client key, same provider key: a retry cannot charge the card twice.
      idempotencyKey: `wallet-topup:${ctx.actor}:${ctx.idempotencyKey}`,
      description: `Wallet top-up ${pending.id}`,
    });
  } catch (err) {
    await failTopup(pool, pending.id, 'provider_error');
    throw new ApiError(502, 'funding_provider_error', `The card provider did not answer: ${(err as Error).message}`);
  }
  return ctx.finalTx(async (c) => {
    const result = await completeTopup(c, pending.id, outcome);
    if (result.status === 'failed') {
      return ok(
        { error: { code: 'card_declined', message: `The card was declined (${result.failure_reason})`, details: { topup: result } } },
        402,
      );
    }
    return ok(result, 201);
  });
}

async function capture(ctx: Ctx) {
  const id = pathId(ctx, 'Hold');
  const amount = v.optionalAmount(ctx.body);
  return ctx.finalTx(async (c) => {
    const result = await captureHold(c, ctx.userId, id, amount);
    if (!result.ok) {
      // The release is committed together with this 409.
      return ok({ error: { code: 'hold_expired', message: 'The hold expired and its funds were released', details: { hold: result.hold } } }, 409);
    }
    return ok(result.hold);
  });
}

function withdrawalAction(action: WithdrawalAction) {
  return async (ctx: Ctx) => {
    const id = pathId(ctx, 'Withdrawal');
    const reason = v.optionalString(ctx.body, 'reason', { max: 300 });
    if (action === 'reject' && !reason) throw badRequest('reason is required to reject a withdrawal', { field: 'reason' });
    return ctx.finalTx(async (c) => ok(await transitionWithdrawal(c, id, action, reason)));
  };
}

const WITHDRAWAL_STATUSES: readonly WithdrawalStatus[] = ['requested', 'approved', 'paid', 'rejected'];

export function buildRouter(): Router<RouteDef> {
  const r = new Router<RouteDef>();
  const user = (handler: RouteDef['handler']): RouteDef => ({ auth: 'user', handler });
  const admin = (handler: RouteDef['handler']): RouteDef => ({ auth: 'admin', handler });
  const open = (handler: RouteDef['handler']): RouteDef => ({ auth: 'none', handler });

  r.add('GET', '/health', open(async (ctx) => {
    await ctx.deps.pool.query('SELECT 1');
    return ok({ status: 'ok', database: 'up', funding_provider: ctx.deps.funding.name });
  }));

  r.add('GET', '/v1/users', open(async (ctx) => ok({ data: await listUsers(ctx.deps.pool) })));

  r.add('GET', '/v1/me', user(async (ctx) => {
    const me = await findUser(ctx.deps.pool, ctx.userId);
    return ok({ user: me, balances: await getBalances(ctx.deps.pool, ctx.userId) });
  }));

  r.add('GET', '/v1/balances', user(async (ctx) => ok({ data: await getBalances(ctx.deps.pool, ctx.userId) })));

  r.add('GET', '/v1/wallets/:currency/statement', user(async (ctx) => {
    const before = ctx.query.get('before');
    if (before !== null && !/^\d+$/.test(before)) throw badRequest('before must be an entry id');
    return ok(
      await getStatement(ctx.deps.pool, ctx.userId, pathCurrency(ctx), {
        limit: v.queryLimit(ctx.query.get('limit')),
        ...(before !== null ? { before: Number(before) } : {}),
      }),
    );
  }));

  r.add('GET', '/v1/limits', user(async (ctx) => {
    const data = [];
    for (const currency of CURRENCIES) {
      for (const kind of LIMIT_KINDS) data.push(await limitStatus(ctx.deps.pool, ctx.userId, currency, kind));
    }
    return ok({ data });
  }));

  r.add('POST', '/v1/topups', user(topup));
  r.add('GET', '/v1/topups', user(async (ctx) => ok({ data: await listTopups(ctx.deps.pool, ctx.userId, v.queryLimit(ctx.query.get('limit'))) })));

  r.add('POST', '/v1/transfers', user(async (ctx) => {
    const input = {
      to: v.string(ctx.body, 'to', { max: 64 }),
      currency: v.currency(ctx.body),
      amount: v.amount(ctx.body),
      note: v.optionalString(ctx.body, 'note', { max: 140 }),
    };
    return ctx.finalTx(async (c) => ok(await createTransfer(c, ctx.userId, input), 201));
  }));
  r.add('GET', '/v1/transfers', user(async (ctx) => ok({ data: await listTransfers(ctx.deps.pool, ctx.userId, v.queryLimit(ctx.query.get('limit'))) })));

  r.add('POST', '/v1/holds', user(async (ctx) => {
    const input = {
      currency: v.currency(ctx.body),
      amount: v.amount(ctx.body),
      merchant: v.string(ctx.body, 'merchant', { max: 80 }),
      expiresInSeconds: v.optionalInt(ctx.body, 'expires_in_seconds', 1, 30 * 24 * 3600) ?? ctx.deps.holdDefaultTtlSeconds,
    };
    return ctx.finalTx(async (c) => ok(await authorizeHold(c, ctx.userId, input), 201));
  }));
  r.add('GET', '/v1/holds', user(async (ctx) => ok({ data: await listHolds(ctx.deps.pool, ctx.userId, v.queryLimit(ctx.query.get('limit'))) })));
  r.add('POST', '/v1/holds/:id/capture', user(capture));
  r.add('POST', '/v1/holds/:id/release', user(async (ctx) => {
    const id = pathId(ctx, 'Hold');
    return ctx.finalTx(async (c) => ok(await releaseHold(c, ctx.userId, id)));
  }));

  r.add('POST', '/v1/withdrawals', user(async (ctx) => {
    const input = {
      currency: v.currency(ctx.body),
      amount: v.amount(ctx.body),
      destination: v.string(ctx.body, 'destination', { max: 80 }),
    };
    return ctx.finalTx(async (c) => ok(await requestWithdrawal(c, ctx.userId, input), 201));
  }));
  r.add('GET', '/v1/withdrawals', user(async (ctx) => ok({ data: await listWithdrawals(ctx.deps.pool, { userId: ctx.userId }, v.queryLimit(ctx.query.get('limit'))) })));

  r.add('GET', '/v1/admin/trial-balance', admin(async (ctx) => ok(await trialBalance(ctx.deps.pool))));
  r.add('GET', '/v1/admin/transactions', admin(async (ctx) => ok({ data: await recentTransactions(ctx.deps.pool, v.queryLimit(ctx.query.get('limit'))) })));
  r.add('GET', '/v1/admin/withdrawals', admin(async (ctx) => {
    const status = ctx.query.get('status');
    if (status !== null && !WITHDRAWAL_STATUSES.includes(status as WithdrawalStatus)) {
      throw badRequest(`status must be one of ${WITHDRAWAL_STATUSES.join(', ')}`);
    }
    return ok({
      data: await listWithdrawals(ctx.deps.pool, status ? { status: status as WithdrawalStatus } : {}, v.queryLimit(ctx.query.get('limit'))),
    });
  }));
  r.add('POST', '/v1/admin/withdrawals/:id/approve', admin(withdrawalAction('approve')));
  r.add('POST', '/v1/admin/withdrawals/:id/pay', admin(withdrawalAction('pay')));
  r.add('POST', '/v1/admin/withdrawals/:id/reject', admin(withdrawalAction('reject')));
  r.add('POST', '/v1/admin/holds/expire', admin(async (ctx) => {
    const expired = await expireHolds(ctx.deps.pool);
    return ok({ expired: expired.length, holds: expired });
  }));
  r.add('PUT', '/v1/admin/users/:id/limits', admin(async (ctx) => {
    const id = pathId(ctx, 'User');
    if (!(await findUser(ctx.deps.pool, id))) throw notFound('User');
    const kind = ctx.body.kind;
    if (!LIMIT_KINDS.includes(kind as LimitKind)) throw badRequest(`kind must be one of ${LIMIT_KINDS.join(', ')}`);
    const currency = v.currency(ctx.body);
    const limit = { per_txn_max: v.amount(ctx.body, 'per_txn_max'), daily_max: v.amount(ctx.body, 'daily_max') };
    await ctx.finalTx(async (c) => {
      await setUserLimit(c, id, currency, kind as LimitKind, limit);
      return ok(null);
    });
    return ok(await limitStatus(ctx.deps.pool, id, currency, kind as LimitKind));
  }));

  return r;
}
