import { createHash } from 'node:crypto';
import type { ChargeRequest, ChargeResult, FundingProvider } from './provider.js';

/** Payment methods the demo provider understands. Anything else succeeds. */
export const DEMO_DECLINES: Record<string, string> = {
  pm_demo_declined: 'card_declined',
  pm_demo_insufficient_funds: 'insufficient_funds',
  pm_demo_expired: 'expired_card',
};

/**
 * Simulated card funding for demos and tests. Deterministic: the reference
 * is derived from the idempotency key, like a real provider replaying the
 * same charge for the same key.
 */
export class DemoFundingProvider implements FundingProvider {
  readonly name = 'demo';

  async charge(request: ChargeRequest): Promise<ChargeResult> {
    const reference = 'demo_ch_' + createHash('sha256').update(request.idempotencyKey).digest('hex').slice(0, 20);
    const decline = DEMO_DECLINES[request.paymentMethod];
    return decline ? { status: 'failed', reason: decline, reference } : { status: 'succeeded', reference };
  }
}
