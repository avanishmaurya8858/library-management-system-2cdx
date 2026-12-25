import type { Pool } from 'pg';

type Profile = { id: string; displayName: string };

export class ProfileRepository {
  constructor(private readonly pool: Pool) {}

  ready() {
    return this.pool.query('SELECT subject, display_name FROM profile.members LIMIT 0');
  }

  async find(subject: string) {
    const result = await this.pool.query<Profile>(
      'SELECT subject AS id, display_name AS "displayName" FROM profile.members WHERE subject=$1', [subject],
    );
    return result.rows[0];
  }

  async save(subject: string, displayName: string) {
    const result = await this.pool.query<Profile>(
      `INSERT INTO profile.members(subject, display_name) VALUES ($1,$2)
       ON CONFLICT(subject) DO UPDATE SET display_name=EXCLUDED.display_name
       RETURNING subject AS id, display_name AS "displayName"`, [subject, displayName],
    );
    return result.rows[0]!;
  }
}
