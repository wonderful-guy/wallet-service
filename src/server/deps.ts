import type { Config } from './config.js';
import type { Pool } from './db.js';
import type { AppDeps } from './http/app.js';
import { DemoFundingProvider } from './funding/demo.js';
import type { FundingProvider } from './funding/provider.js';
import { StripeFundingProvider } from './funding/stripe.js';

export function fundingFromConfig(config: Config): FundingProvider {
  return config.fundingProvider === 'stripe'
    ? new StripeFundingProvider({ secretKey: config.stripeSecretKey! })
    : new DemoFundingProvider();
}

export function buildDeps(config: Config, pool: Pool, webDir?: string): AppDeps {
  return {
    pool,
    funding: fundingFromConfig(config),
    holdDefaultTtlSeconds: config.holdDefaultTtlSeconds,
    ...(webDir ? { webDir } : {}),
  };
}
