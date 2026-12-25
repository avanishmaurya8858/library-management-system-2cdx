import type { Pool, PoolClient } from 'pg';
import { transaction } from '@library/runtime';
import type { Identity } from '@library/contracts';
import type { Session } from './tokens';

export class AuthRepository {
  constructor(private readonly pool: Pool) {}

  ready() {
    return this.pool.query(`SELECT a.role, s.revoked_at, t.used_at FROM auth.accounts a
      JOIN auth.sessions s ON s.account_id=a.id JOIN auth.refresh_tokens t ON t.session_id=s.id LIMIT 0`);
  }

  async register(email: string, hash: string) {
    const result = await this.pool.query<{ id: string }>(
      'INSERT INTO auth.accounts(email,password_hash) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING id',
      [email, hash],
    );
    return result.rows[0]?.id;
  }

  async find(email: string) {
    const result = await this.pool.query<Identity & { hash: string }>(
      'SELECT id AS sub, role, password_hash AS hash FROM auth.accounts WHERE email=$1', [email],
    );
    return result.rows[0];
  }

  async login(actor: Identity, next: Buffer): Promise<Session> {
    return transaction(this.pool, async client => {
      const result = await client.query<{ id: string }>(
        'INSERT INTO auth.sessions(account_id) VALUES ($1) RETURNING id', [actor.sub],
      );
      const sid = result.rows[0]!.id;
      await saveRefresh(client, sid, next);
      return { sub: actor.sub, role: actor.role, sid };
    });
  }

  rotate(previous: Buffer, next: Buffer) {
    return transaction(this.pool, async client => {
      // Serialize every refresh and logout for this family on the same session row.
      const result = await client.query<Session>(
        `SELECT s.id AS sid, a.id AS sub, a.role
         FROM auth.refresh_tokens t JOIN auth.sessions s ON t.session_id=s.id
         JOIN auth.accounts a ON a.id=s.account_id
         WHERE t.digest=$1 AND s.revoked_at IS NULL AND s.expires_at>now()
         FOR UPDATE OF s`, [previous],
      );
      const session = result.rows[0];
      if (!session) return;
      const consumed = await client.query(
        'UPDATE auth.refresh_tokens SET used_at=now() WHERE digest=$1 AND used_at IS NULL', [previous],
      );
      if (!consumed.rowCount) {
        await client.query('UPDATE auth.sessions SET revoked_at=now() WHERE id=$1', [session.sid]);
        // Returning commits revocation. Throwing here would roll it back.
        return;
      }
      await saveRefresh(client, session.sid, next);
      return session;
    });
  }

  async active({ sub, sid, role }: Session) {
    const result = await this.pool.query(
      `SELECT 1 FROM auth.sessions s JOIN auth.accounts a ON s.account_id=a.id
       WHERE s.id=$1 AND a.id=$2 AND a.role=$3 AND s.revoked_at IS NULL AND s.expires_at>now()`,
      [sid, sub, role],
    );
    return result.rowCount === 1;
  }

  async revoke({ sid, sub }: Session) {
    await this.pool.query(
      `UPDATE auth.sessions SET revoked_at=now() WHERE id=$1 AND account_id=$2 AND revoked_at IS NULL`,
      [sid, sub],
    );
  }
}

async function saveRefresh(client: PoolClient, sid: string, digest: Buffer) {
  await client.query('INSERT INTO auth.refresh_tokens(session_id,digest) VALUES ($1,$2)', [sid, digest]);
}
