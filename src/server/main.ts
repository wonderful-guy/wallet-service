import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { createPool, describeError, redactUrl, type Pool } from './db.js';
import { buildDeps } from './deps.js';
import { createServer } from './http/app.js';
import { buildRouter } from './http/routes.js';
import { purgeIdempotencyKeys } from './idempotency.js';
import { migrate } from './migrate.js';
import { seedDemoData } from './seed.js';
import { expireHolds } from './services/holds.js';

if (existsSync('.env')) process.loadEnvFile('.env');

async function checkDatabase(pool: Pool, url: string): Promise<boolean> {
  try {
    await pool.query('SELECT 1');
    return true;
  } catch (err) {
    const reason = describeError(err);
    console.error(`
  Cannot reach Postgres at ${redactUrl(url)}
  (${reason})

  Start the bundled database first:
    macOS / Linux:  ./scripts/setup.sh
    Windows:        powershell -ExecutionPolicy Bypass -File scripts\\setup.ps1

  Or set DATABASE_URL to an existing Postgres 14+ database, for example:
    DATABASE_URL=postgres://user:pass@localhost:5432/wallet npm start
`);
    return false;
  }
}

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl, 20);
  pool.on('error', (err) => console.error('Postgres pool error:', err.message));
  if (!(await checkDatabase(pool, config.databaseUrl))) {
    await pool.end();
    process.exit(1);
  }

  const applied = await migrate(pool);
  if (applied.length) console.log(`Applied migrations: ${applied.join(', ')}`);
  if (config.seedDemoData && (await seedDemoData(pool))) console.log('Seeded demo users: alice, ben, carla, dev');

  const webDir = fileURLToPath(new URL('../web/', import.meta.url));
  const deps = buildDeps(config, pool, webDir);
  const router = buildRouter();
  // "localhost" can resolve to ::1 or 127.0.0.1 depending on the OS and
  // browser, so listen on both loopback addresses. Nothing else is exposed.
  const hosts = config.host === 'localhost' ? ['127.0.0.1', '::1'] : [config.host];
  const servers = hosts.map(() => createServer(deps, router));

  const sweep = async () => {
    try {
      const expired = await expireHolds(pool);
      if (expired.length) console.log(`Expired ${expired.length} hold(s)`);
      await purgeIdempotencyKeys(pool, config.idempotencyRetentionHours);
    } catch (err) {
      console.error('Sweeper failed:', (err as Error).message);
    }
  };
  const timer = config.sweepIntervalMs > 0 ? setInterval(sweep, config.sweepIntervalMs) : undefined;
  void sweep();

  await Promise.all(
    servers.map(
      (server, i) =>
        new Promise<void>((resolve, reject) => {
          server.once('error', (err: NodeJS.ErrnoException) => {
            // A machine without IPv6 cannot bind ::1. The IPv4 listener is enough.
            if (i > 0 && (err.code === 'EADDRNOTAVAIL' || err.code === 'EAFNOSUPPORT')) resolve();
            else reject(err);
          });
          server.listen(config.port, hosts[i], resolve);
        }),
    ),
  ).catch((err: NodeJS.ErrnoException) => {
    console.error(err.code === 'EADDRINUSE' ? `Port ${config.port} is in use. Set PORT to another value.` : err.message);
    process.exit(1);
  });
  const shown = config.host === 'localhost' || config.host === '0.0.0.0' ? 'localhost' : config.host;
  console.log(`wallet-service listening on http://${shown}:${config.port}`);
  console.log(`  UI:       http://${shown}:${config.port}/`);
  console.log(`  API docs: http://${shown}:${config.port}/docs`);
  console.log(`  Funding:  ${config.fundingProvider}${config.fundingProvider === 'demo' ? ' (simulated cards)' : ''}`);

  const shutdown = () => {
    if (timer) clearInterval(timer);
    let open = servers.length;
    for (const server of servers) server.close(() => --open === 0 && void pool.end().then(() => process.exit(0)));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
