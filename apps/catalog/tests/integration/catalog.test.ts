import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import type { PoolClient } from 'pg';
import request from 'supertest';
import { BookRepository } from '../../src/books/book.repository';
import { createApp } from '../../src/app';
import { createPool } from '../../src/database/pool';
import { migrate } from '../../src/database/migrate';
import { seed } from '../../src/database/seed';

const pool = createPool('library_test');
const fixtures = JSON.parse(readFileSync(join(__dirname, '../../../../fixtures/books.json'), 'utf8'));
let client: PoolClient;
let server: Server;

beforeAll(async () => {
  // All test DDL, seeds and HTTP reads use one transaction on the isolated database.
  client = await pool.connect();
  await client.query('BEGIN');
  await migrate(client);
  await migrate(client);
  await seed(client);
  await seed(client);
  server = createApp(client).listen(0, '127.0.0.1');
  await once(server, 'listening');
});

afterAll(async () => {
  if (server?.listening) {
    server.close();
    await once(server, 'close');
  }
  if (client) {
    await client.query('ROLLBACK');
    client.release();
  }
  await pool.end();
});

it('applies each migration once and emits one event per fixture after two seeds', async () => {
  const versions = await client.query('SELECT version FROM catalog.schema_migrations ORDER BY version');
  expect(versions.rows).toEqual([{ version: '001_create_books.sql' }, { version: '002_book_outbox.sql' }]);
  const events = await client.query('SELECT event FROM catalog.outbox ORDER BY book_id');
  expect(events.rows.map(row => row.event.data)).toEqual(fixtures.map((entry: object) => ({ ...entry, revision: 1 })));
  const rows = await client.query('SELECT id, title, author, summary FROM catalog.books ORDER BY id');
  expect(rows.rows).toEqual(fixtures);
});

it('preserves existing edits on reseed', async () => {
  await client.query('SAVEPOINT edited');
  try {
    await client.query("UPDATE catalog.books SET title = 'Local edit' WHERE id = 'b01'");
    await seed(client);
    const result = await client.query("SELECT title FROM catalog.books WHERE id = 'b01'");
    expect(result.rows[0].title).toBe('Local edit');
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT edited');
  }
});

it('returns only public fields and generates a request ID per request', async () => {
  const first = await request(server).get('/v1/books/b01').expect(200).expect(fixtures[0]);
  const list = await request(server).get('/v1/books').expect(200).expect({ items: fixtures, total: 6 });
  expect(first.headers['x-request-id']).toBeTruthy();
  expect(list.headers['x-request-id']).not.toBe(first.headers['x-request-id']);
});

it.each([0, 2, 4, 6, 100])('orders pages and preserves total at offset %i', async offset => {
  await request(server).get('/v1/books?limit=2&offset=' + offset)
    .expect(200).expect({ items: fixtures.slice(offset, offset + 2), total: 6 });
});

it.each(['limit=-1', 'limit=0', 'limit=101', 'limit=2&limit=3', 'offset=-2', 'offset=text', 'offset=0.2'])(
  'rejects %s', async query => {
    const result = await request(server).get('/v1/books?' + query).expect(400);
    expect(result.body.error.code).toBe('INVALID_PAGINATION');
  },
);

it('distinguishes malformed IDs from unknown books', async () => {
  await request(server).get('/v1/books/invalid').expect(400);
  await request(server).get('/v1/books/%ZZ').expect(400);
  await request(server).get('/v1/books/b99').expect(404)
    .expect({ error: { code: 'BOOK_NOT_FOUND', message: 'Book not found' } });
});

it('protects writes and has no delete route', async () => {
  await request(server).post('/v1/books').expect(401);
  await request(server).put('/v1/books/b01').expect(401);
  await request(server).delete('/v1/books/b01').expect(404);
});

it('keeps liveness independent of table access and recovers after rollback', async () => {
  await request(server).get('/health/ready').expect(200);
  await client.query('SAVEPOINT missing_table');
  try {
    await client.query('ALTER TABLE catalog.books RENAME TO books_offline');
    await request(server).get('/health/ready').expect(503);
    await request(server).get('/health/live').expect(200);
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT missing_table');
  }
  await request(server).get('/health/ready').expect(200);
});

it('fails readiness when a column required by the book routes is missing', async () => {
  await client.query('SAVEPOINT incomplete_schema');
  try {
    await client.query('ALTER TABLE catalog.books RENAME COLUMN title TO old_title');
    await request(server).get('/health/ready').expect(503);
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT incomplete_schema');
  }
});

it('correlates a database error with its request without exposing SQL or query strings', async () => {
  await client.query('SAVEPOINT missing_column');
  const output = jest.spyOn(console, 'log').mockImplementation(() => {});
  try {
    await client.query('ALTER TABLE catalog.books RENAME COLUMN title TO renamed_title');
    const result = await request(server).get('/v1/books/b01?debug=private-value').expect(500);
    expect(result.body).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected server error' } });

    const requestId = result.headers['x-request-id'];
    const records = output.mock.calls.map(([line]) => JSON.parse(line));
    expect(records).toEqual([
      expect.objectContaining({ event: 'http.error', code: '42703', requestId }),
      expect.objectContaining({ event: 'http.request', route: '/v1/books/:id', status: 500, requestId }),
    ]);
    expect(JSON.stringify(records)).not.toMatch(/private-value|SELECT|column|renamed_title/i);
  } finally {
    output.mockRestore();
    await client.query('ROLLBACK TO SAVEPOINT missing_column');
  }
});

it('rolls back the book revision if the outbox rejects the same write', async () => {
  await client.query('SAVEPOINT rejected_event');
  try {
    await client.query('ALTER TABLE catalog.outbox ADD CHECK (version < 2)');
    await client.query('SAVEPOINT before_update');
    const books = new BookRepository(client);
    await expect(books.update({ ...fixtures[0], title: 'Must roll back' })).rejects.toMatchObject({ code: '23514' });
    await client.query('ROLLBACK TO SAVEPOINT before_update');
    expect(await books.snapshots('', 1)).toEqual([{ ...fixtures[0], revision: 1 }]);
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT rejected_event');
  }
});

it('measures pending age from the event time even after a retry is scheduled', async () => {
  await client.query('SAVEPOINT age');
  const sample = async () => {
    const { text } = await request(server).get('/metrics').expect(200);
    const line = text.split('\n').find(value => value.startsWith('library_outbox_oldest_pending_seconds{'));
    return Number(line?.split(' ').at(-1));
  };
  try {
    await client.query(`UPDATE catalog.outbox SET next_attempt=now()+interval '10 seconds',
      event=jsonb_set(event,'{occurredAt}',to_jsonb(now()-interval '3 minutes'))`);
    expect(await sample()).toBeCloseTo(180);
    await client.query('UPDATE catalog.outbox SET sent_at=now()');
    expect(await sample()).toBe(0);
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT age');
  }
});
