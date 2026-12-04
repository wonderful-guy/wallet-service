// Database tasks used by scripts/setup.sh and scripts/setup.ps1:
//   node dist/server/cli.js wait     wait until Postgres accepts connections
//   node dist/server/cli.js setup    run migrations and seed demo data
import { existsSync } from 'node:fs';
import { loadConfig } from './config.js';
import { createPool, describeError, redactUrl } from './db.js';
import { migrate } from './migrate.js';
import { seedDemoData } from './seed.js';

if (existsSync('.env')) process.loadEnvFile('.env');

async function run(command: string | undefined): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl, 2);
  try {
    if (command === 'wait') {
      const deadline = Date.now() + 60_000;
      for (;;) {
        try {
          await pool.query('SELECT 1');
          console.log(`Postgres is up at ${redactUrl(config.databaseUrl)}`);
          return;
        } catch (err) {
          if (Date.now() > deadline) throw new Error(`Postgres did not come up in 60s: ${describeError(err)}`);
          await new Promise((r) => setTimeout(r, 1000));
        }
      }
    }
    if (command === 'setup') {
      const applied = await migrate(pool);
      console.log(applied.length ? `Applied migrations: ${applied.join(', ')}` : 'Migrations are up to date');
      console.log((await seedDemoData(pool)) ? 'Seeded demo users: alice, ben, carla, dev' : 'Demo data already present');
      return;
    }
    throw new Error('Usage: cli.js <wait|setup>');
  } finally {
    await pool.end();
  }
}

run(process.argv[2]).catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
