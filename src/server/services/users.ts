import type { Client, Pool } from '../db.js';
import { CURRENCIES } from '../money.js';

export interface User {
  id: string;
  handle: string;
  name: string;
  created_at: string;
}

/** Creates a user with a wallet, holds and pending-withdrawals account per currency. */
export async function createUser(client: Client, handle: string, name: string): Promise<User> {
  const { rows } = await client.query<User>(
    'INSERT INTO users (handle, name) VALUES ($1, $2) RETURNING id, handle, name, created_at',
    [handle, name],
  );
  const user = rows[0]!;
  for (const currency of CURRENCIES) {
    for (const kind of ['wallet', 'holds', 'withdrawals_pending'] as const) {
      await client.query(
        `INSERT INTO accounts (code, user_id, kind, currency, normal_side, tracks_balance)
         VALUES ($1, $2, $3, $4, 'credit', true)`,
        [`user:${user.id}:${kind}:${currency}`, user.id, kind, currency],
      );
    }
  }
  return user;
}

export async function listUsers(db: Pool | Client): Promise<User[]> {
  return (await db.query<User>('SELECT id, handle, name, created_at FROM users ORDER BY name')).rows;
}

export async function findUser(db: Pool | Client, idOrHandle: string): Promise<User | undefined> {
  const isUuid = /^[0-9a-f-]{36}$/i.test(idOrHandle);
  const { rows } = await db.query<User>(
    `SELECT id, handle, name, created_at FROM users WHERE ${isUuid ? 'id = $1::uuid' : 'handle = $1'}`,
    [isUuid ? idOrHandle : idOrHandle.replace(/^@/, '').toLowerCase()],
  );
  return rows[0];
}
