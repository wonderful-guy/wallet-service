import type { Currency } from '../money.js';

export interface ChargeRequest {
  amount: number;
  currency: Currency;
  /** Provider payment method, e.g. "pm_card_visa" for Stripe test mode. */
  paymentMethod: string;
  /** Passed through to the provider so a retried top-up never charges twice. */
  idempotencyKey: string;
  description: string;
}

export type ChargeResult =
  | { status: 'succeeded'; reference: string }
  | { status: 'failed'; reason: string; reference?: string };

/**
 * Where top-up money comes from. The wallet only needs to know whether the
 * charge succeeded and a reference to reconcile against later.
 */
export interface FundingProvider {
  readonly name: string;
  charge(request: ChargeRequest): Promise<ChargeResult>;
}
