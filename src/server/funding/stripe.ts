import type { ChargeRequest, ChargeResult, FundingProvider } from './provider.js';

export interface StripeOptions {
  secretKey: string;
  apiBase?: string;
  fetch?: typeof fetch;
}

export class FundingProviderError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'FundingProviderError';
  }
}

interface StripeIntent {
  id: string;
  status: string;
  last_payment_error?: { decline_code?: string; code?: string };
}

interface StripeErrorBody {
  error?: { type?: string; code?: string; decline_code?: string; message?: string; payment_intent?: { id?: string } };
}

/**
 * Funds a top-up with a confirmed Stripe PaymentIntent. Uses the REST API
 * directly (no SDK) and forwards the idempotency key, so a retry after a
 * timeout returns the same PaymentIntent instead of charging again.
 */
export class StripeFundingProvider implements FundingProvider {
  readonly name = 'stripe';
  private readonly base: string;
  private readonly http: typeof fetch;

  constructor(private readonly options: StripeOptions) {
    this.base = options.apiBase ?? 'https://api.stripe.com';
    this.http = options.fetch ?? fetch;
  }

  async charge(request: ChargeRequest): Promise<ChargeResult> {
    const form = new URLSearchParams({
      amount: String(request.amount),
      currency: request.currency.toLowerCase(),
      payment_method: request.paymentMethod,
      confirm: 'true',
      description: request.description,
      'automatic_payment_methods[enabled]': 'true',
      'automatic_payment_methods[allow_redirects]': 'never',
    });
    let res: Response;
    try {
      res = await this.http(`${this.base}/v1/payment_intents`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.options.secretKey}`,
          'content-type': 'application/x-www-form-urlencoded',
          'idempotency-key': request.idempotencyKey,
        },
        body: form,
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new FundingProviderError(`Stripe request failed: ${(err as Error).message}`);
    }

    if (res.ok) {
      const intent = (await res.json()) as StripeIntent;
      if (intent.status === 'succeeded') return { status: 'succeeded', reference: intent.id };
      // requires_action (3DS) and friends need a client side step this API does not offer.
      return { status: 'failed', reason: intent.last_payment_error?.decline_code ?? intent.status, reference: intent.id };
    }

    const body = (await res.json().catch(() => ({}))) as StripeErrorBody;
    if (res.status === 402 && body.error?.type === 'card_error') {
      return {
        status: 'failed',
        reason: body.error.decline_code ?? body.error.code ?? 'card_declined',
        ...(body.error.payment_intent?.id ? { reference: body.error.payment_intent.id } : {}),
      };
    }
    throw new FundingProviderError(body.error?.message ?? `Stripe returned HTTP ${res.status}`, res.status);
  }
}
