export interface Config {
  databaseUrl: string;
  port: number;
  host: string;
  fundingProvider: 'demo' | 'stripe';
  stripeSecretKey: string | undefined;
  holdDefaultTtlSeconds: number;
  sweepIntervalMs: number;
  idempotencyRetentionHours: number;
  seedDemoData: boolean;
}

export const DEFAULT_DATABASE_URL = 'postgres://wallet:wallet@localhost:5433/wallet';

function int(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a non-negative integer, got "${raw}"`);
  return n;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const stripeSecretKey = env.STRIPE_SECRET_KEY || undefined;
  const provider = (env.FUNDING_PROVIDER || (stripeSecretKey ? 'stripe' : 'demo')).toLowerCase();
  if (provider !== 'demo' && provider !== 'stripe') throw new Error(`FUNDING_PROVIDER must be "demo" or "stripe"`);
  if (provider === 'stripe' && !stripeSecretKey) throw new Error('FUNDING_PROVIDER=stripe needs STRIPE_SECRET_KEY');
  return {
    databaseUrl: env.DATABASE_URL || DEFAULT_DATABASE_URL,
    port: int(env, 'PORT', 3000),
    host: env.HOST || 'localhost',
    fundingProvider: provider,
    stripeSecretKey,
    holdDefaultTtlSeconds: int(env, 'HOLD_DEFAULT_TTL_SECONDS', 7 * 24 * 3600),
    sweepIntervalMs: int(env, 'SWEEP_INTERVAL_MS', 15_000),
    idempotencyRetentionHours: int(env, 'IDEMPOTENCY_RETENTION_HOURS', 24),
    seedDemoData: env.SEED_DEMO_DATA !== 'false',
  };
}
