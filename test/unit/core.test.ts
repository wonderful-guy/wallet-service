import { describe, expect, it } from 'vitest';
import { loadConfig, DEFAULT_DATABASE_URL } from '../../src/server/config.js';
import { redactUrl } from '../../src/server/db.js';
import { ApiError } from '../../src/server/http/errors.js';
import { Router } from '../../src/server/http/router.js';
import * as v from '../../src/server/http/validate.js';
import { canonicalJson, requestHash, validateKey } from '../../src/server/idempotency.js';
import { assertBalanced } from '../../src/server/ledger.js';
import { formatMoney, isValidAmount, MAX_AMOUNT } from '../../src/server/money.js';
import { evaluateLimit, startOfUtcDay } from '../../src/server/services/limits.js';
import { nextWithdrawalStatus } from '../../src/server/services/withdrawals.js';
import { parseMajor } from '../../src/web/money.js';

describe('money', () => {
  it('accepts only positive safe integers up to the cap', () => {
    expect(isValidAmount(1)).toBe(true);
    expect(isValidAmount(MAX_AMOUNT)).toBe(true);
    for (const bad of [0, -1, 1.5, MAX_AMOUNT + 1, '10', NaN, Infinity, null]) expect(isValidAmount(bad)).toBe(false);
  });

  it('formats minor units', () => {
    expect(formatMoney(123456, 'USD')).toBe('$1,234.56');
    expect(formatMoney(5, 'EUR')).toBe('€0.05');
  });

  it('parses typed amounts without floating point errors', () => {
    expect(parseMajor('0.29')).toBe(29);
    expect(parseMajor('1,234.5')).toBe(123450);
    expect(parseMajor('19.99')).toBe(1999);
    expect(parseMajor('10')).toBe(1000);
    for (const bad of ['', 'abc', '1.234', '-5', '0', '0.00', '1e3']) expect(parseMajor(bad)).toBeNull();
  });
});

describe('ledger balance check', () => {
  it('accepts balanced multi line transactions', () => {
    expect(() =>
      assertBalanced([
        { accountId: 'a', direction: 'debit', amount: 1000 },
        { accountId: 'b', direction: 'credit', amount: 700 },
        { accountId: 'c', direction: 'credit', amount: 300 },
      ]),
    ).not.toThrow();
  });

  it('rejects unbalanced, single line and non integer entries', () => {
    expect(() => assertBalanced([{ accountId: 'a', direction: 'debit', amount: 1 }, { accountId: 'b', direction: 'credit', amount: 2 }])).toThrow(/Unbalanced/);
    expect(() => assertBalanced([{ accountId: 'a', direction: 'debit', amount: 1 }])).toThrow(/two entries/);
    expect(() => assertBalanced([{ accountId: 'a', direction: 'debit', amount: 0.5 }, { accountId: 'b', direction: 'credit', amount: 0.5 }])).toThrow(/Invalid/);
  });
});

describe('idempotency helpers', () => {
  it('canonical JSON ignores key order and undefined fields', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: null }, u: undefined })).toBe('{"a":{"c":null,"d":[1,{"x":1,"y":2}]},"b":1}');
  });

  it('request hash depends on method, path and body', () => {
    const base = requestHash('POST', '/v1/transfers', { amount: 1 });
    expect(requestHash('post', '/v1/transfers', { amount: 1 })).toBe(base);
    expect(requestHash('POST', '/v1/holds', { amount: 1 })).not.toBe(base);
    expect(requestHash('POST', '/v1/transfers', { amount: 2 })).not.toBe(base);
  });

  it('validates the header', () => {
    expect(validateKey('abc-123')).toBe('abc-123');
    expect(() => validateKey(undefined)).toThrow(ApiError);
    expect(() => validateKey('has space')).toThrow(/visible ASCII/);
    expect(() => validateKey('x'.repeat(256))).toThrow();
  });
});

describe('limits', () => {
  const limit = { per_txn_max: 1000, daily_max: 2500 };
  it('checks per transaction first, then the daily total', () => {
    expect(evaluateLimit(limit, 0, 1000)).toBeNull();
    expect(evaluateLimit(limit, 0, 1001)).toBe('per_transaction');
    expect(evaluateLimit(limit, 1500, 1000)).toBeNull();
    expect(evaluateLimit(limit, 1501, 1000)).toBe('daily');
  });

  it('uses the UTC day', () => {
    expect(startOfUtcDay(new Date('2026-03-08T23:59:59-08:00')).toISOString()).toBe('2026-03-09T00:00:00.000Z');
  });
});

describe('withdrawal state machine', () => {
  it('allows only the documented transitions', () => {
    expect(nextWithdrawalStatus('requested', 'approve')).toBe('approved');
    expect(nextWithdrawalStatus('approved', 'pay')).toBe('paid');
    expect(nextWithdrawalStatus('requested', 'reject')).toBe('rejected');
    expect(nextWithdrawalStatus('approved', 'reject')).toBe('rejected');
    expect(nextWithdrawalStatus('requested', 'pay')).toBeNull();
    expect(nextWithdrawalStatus('paid', 'reject')).toBeNull();
    expect(nextWithdrawalStatus('rejected', 'approve')).toBeNull();
  });
});

describe('router', () => {
  const r = new Router<string>().add('GET', '/v1/holds', 'list').add('POST', '/v1/holds/:id/capture', 'capture');
  it('matches params and trailing slashes', () => {
    expect(r.match('POST', '/v1/holds/abc/capture')).toEqual({ kind: 'found', handler: 'capture', params: { id: 'abc' } });
    expect(r.match('GET', '/v1/holds/')).toMatchObject({ kind: 'found', handler: 'list' });
  });
  it('distinguishes 404 from 405', () => {
    expect(r.match('DELETE', '/v1/holds')).toEqual({ kind: 'method_not_allowed', allowed: ['GET'] });
    expect(r.match('GET', '/v1/holds/abc')).toEqual({ kind: 'not_found' });
  });
});

describe('validation', () => {
  it('reads typed fields and rejects bad input with 400', () => {
    const body = v.asObject({ currency: 'EUR', amount: 250, note: '  hi  ' });
    expect(v.currency(body)).toBe('EUR');
    expect(v.amount(body)).toBe(250);
    expect(v.optionalString(body, 'note')).toBe('hi');
    expect(v.optionalString(body, 'missing')).toBeUndefined();
    expect(() => v.currency({ currency: 'usd' })).toThrow(ApiError);
    expect(() => v.asObject([1])).toThrow(/JSON object/);
    expect(() => v.optionalInt({ n: 0 }, 'n', 1, 10)).toThrow();
    expect(() => v.queryLimit('500')).toThrow();
    expect(v.queryLimit(null)).toBe(50);
  });
});

describe('config', () => {
  it('defaults to demo funding and the docker compose database', () => {
    const c = loadConfig({});
    expect(c).toMatchObject({ databaseUrl: DEFAULT_DATABASE_URL, port: 3000, host: 'localhost', fundingProvider: 'demo', seedDemoData: true });
  });
  it('switches to Stripe when a key is present and validates numbers', () => {
    expect(loadConfig({ STRIPE_SECRET_KEY: 'sk_test_x' }).fundingProvider).toBe('stripe');
    expect(loadConfig({ STRIPE_SECRET_KEY: 'sk_test_x', FUNDING_PROVIDER: 'demo' }).fundingProvider).toBe('demo');
    expect(() => loadConfig({ FUNDING_PROVIDER: 'stripe' })).toThrow(/STRIPE_SECRET_KEY/);
    expect(() => loadConfig({ PORT: 'abc' })).toThrow(/PORT/);
  });
  it('redacts passwords before printing a URL', () => {
    expect(redactUrl('postgres://wallet:secret@db:5432/wallet')).toBe('postgres://wallet:***@db:5432/wallet');
  });
});
