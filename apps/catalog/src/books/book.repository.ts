import type { Pool, PoolClient } from 'pg';
import type { Book } from './book';

export class BookRepository {
  constructor(private readonly db: Pool | PoolClient) {}

  async ready() {
    // Check access to the migrated table, even when it is empty.
    await this.db.query('SELECT id, title, author, summary, revision FROM catalog.books LIMIT 0');
  }

  async findById(id: string) {
    const result = await this.db.query<Book>(
      'SELECT id, title, author, summary FROM catalog.books WHERE id = $1', [id],
    );
    return result.rows[0];
  }

  async create({ id, title, author, summary }: Book) {
    const result = await this.db.query<Book>(
      `INSERT INTO catalog.books (id, title, author, summary)
       VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING
       RETURNING id, title, author, summary`, [id, title, author, summary],
    );
    return result.rows[0];
  }

  async update({ id, title, author, summary }: Book) {
    const result = await this.db.query<Book>(
      `UPDATE catalog.books SET title=$2, author=$3, summary=$4, revision=revision+1
       WHERE id=$1 RETURNING id, title, author, summary`, [id, title, author, summary],
    );
    return result.rows[0];
  }

  async list(limit: number, offset: number) {
    // One statement keeps total and page in the same snapshot, even past the last page.
    const result = await this.db.query<{ items: Book[]; total: number }>(
      `SELECT (SELECT count(*)::int FROM catalog.books) AS total,
              COALESCE(json_agg(page ORDER BY page.id), '[]'::json) AS items
       FROM (
         SELECT id, title, author, summary FROM catalog.books
         ORDER BY id LIMIT $1 OFFSET $2
       ) AS page`,
      [limit, offset],
    );
    return result.rows[0]!;
  }
}
