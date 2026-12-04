import { describe, expect, it } from 'vitest';
import { DemoFundingProvider } from '../../src/server/funding/demo.js';
import { FundingProviderError, StripeFundingProvider } from '../../src/server/funding/stripe.js';

const req = { amount: 2500, currency: 'USD' as const, paymentMethod: 'pm_card_visa', idempotencyKey: 'k-1', description: 'Top-up' };

function fakeFetch(status: number, body: unknown, seen: { url?: string; init?: RequestInit } = {}): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    seen.url = String(url);
    seen.init = init;
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

describe('demo funding provider', () => {
  it('approves by default with a reference derived from the key', async () => {
    const p = new DemoFundingProvider();
    const a = await p.charge(req);
    const b = await p.charge(req);
    expect(a.status).toBe('succeeded');
    expect(a).toEqual(b);
  });
  it('declines the documented test payment methods', async () => {
    const p = new DemoFundingProvider();
    expect(await p.charge({ ...req, paymentMethod: 'pm_demo_declined' })).toMatchObject({ status: 'failed', reason: 'card_declined' });
    expect(await p.charge({ ...req, paymentMethod: 'pm_demo_insufficient_funds' })).toMatchObject({ reason: 'insufficient_funds' });
  });
});

describe('Stripe funding provider', () => {
  it('creates a confirmed PaymentIntent with the idempotency key forwarded', async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    const p = new StripeFundingProvider({ secretKey: 'sk_test_123', fetch: fakeFetch(200, { id: 'pi_1', status: 'succeeded' }, seen) });
    expect(await p.charge(req)).toEqual({ status: 'succeeded', reference: 'pi_1' });
    expect(seen.url).toBe('https://api.stripe.com/v1/payment_intents');
    const headers = seen.init!.headers as Record<string, string>;
    expect(headers['idempotency-key']).toBe('k-1');
    expect(headers.authorization).toBe('Bearer sk_test_123');
    const form = new URLSearchParams(String(seen.init!.body));
    expect(form.get('amount')).toBe('2500');
    expect(form.get('currency')).toBe('usd');
    expect(form.get('confirm')).toBe('true');
    expect(form.get('automatic_payment_methods[allow_redirects]')).toBe('never');
  });

  it('maps card errors to a failed charge with the decline code', async () => {
    const p = new StripeFundingProvider({
      secretKey: 'sk',
      fetch: fakeFetch(402, { error: { type: 'card_error', code: 'card_declined', decline_code: 'insufficient_funds', payment_intent: { id: 'pi_2' } } }),
    });
    expect(await p.charge(req)).toEqual({ status: 'failed', reason: 'insufficient_funds', reference: 'pi_2' });
  });

  it('treats intents that need customer action as failed', async () => {
    const p = new StripeFundingProvider({ secretKey: 'sk', fetch: fakeFetch(200, { id: 'pi_3', status: 'requires_action' }) });
    expect(await p.charge(req)).toMatchObject({ status: 'failed', reason: 'requires_action' });
  });

  it('throws on API and network errors so the request can be retried', async () => {
    const p = new StripeFundingProvider({ secretKey: 'sk', fetch: fakeFetch(500, { error: { message: 'boom' } }) });
    await expect(p.charge(req)).rejects.toBeInstanceOf(FundingProviderError);
    const down = new StripeFundingProvider({ secretKey: 'sk', fetch: (async () => { throw new TypeError('fetch failed'); }) as typeof fetch });
    await expect(down.charge(req)).rejects.toThrow(/fetch failed/);
  });
});
