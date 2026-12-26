import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { Book, SourceBook } from '@library/contracts';

export class BookRepository {
  constructor(private readonly db: Pool | PoolClient) {}

  async ready() {
    // Check access to the migrated table, even when it is empty.
    await this.db.query('SELECT id, title, author, summary, revision FROM catalog.books LIMIT 0');
    await this.db.query('SELECT event_id, book_id, version, event FROM catalog.outbox LIMIT 0');
  }

  async findById(id: string) {
    const result = await this.db.query<Book>(
      'SELECT id, title, author, summary FROM catalog.books WHERE id = $1', [id],
    );
    return result.rows[0];
  }

  async batch(ids: string[]) {
    const result = await this.db.query<Book>(
      'SELECT id,title,author,summary FROM catalog.books WHERE id=ANY($1::text[])', [ids],
    );
    return result.rows;
  }

  async snapshots(after: string, limit: number) {
    const result = await this.db.query<SourceBook>(
      `SELECT id,title,author,summary,revision FROM catalog.books
       WHERE id > $1 ORDER BY id LIMIT $2`, [after, limit],
    );
    return result.rows;
  }

  create(input: Book, correlationId: string = randomUUID()) {
    return this.write(input, correlationId, 'create');
  }

  update(input: Book, correlationId: string = randomUUID()) {
    return this.write(input, correlationId, 'update');
  }

  private async write({ id, title, author, summary }: Book, correlationId: string, operation: 'create' | 'update') {
    const change = operation === 'create'
      ? `INSERT INTO catalog.books(id,title,author,summary)
         VALUES ($1,$2,$3,$4) ON CONFLICT(id) DO NOTHING`
      : `UPDATE catalog.books SET title=$2, author=$3, summary=$4, revision=revision+1 WHERE id=$1`;
    // One statement commits the book and exact revision snapshot together.
    // A conflict or missing target produces no changed row and therefore no event.
    const result = await this.db.query<Book>(
      `WITH changed AS (${change} RETURNING id,title,author,summary,revision),
       queued AS (
         INSERT INTO catalog.outbox(event_id,book_id,version,event)
         SELECT $5::uuid, id, revision, jsonb_build_object(
           'type','BookUpserted.v1','eventId',$5::uuid,'aggregateId',id,
           'version',revision,'occurredAt',$6::text,'correlationId',$7::text,'data',to_jsonb(changed)
         ) FROM changed
       )
       SELECT id,title,author,summary FROM changed`,
      [id, title, author, summary, randomUUID(), new Date().toISOString(), correlationId],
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
