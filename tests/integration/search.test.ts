import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import express, { type Express } from 'express';
import request from 'supertest';
import { book, bookEvent } from '@library/contracts';
import { databasePool, openRabbit, publishEvent, relayPending, transaction, type Rabbit } from '@library/runtime';
import { createApp } from '../../apps/catalog/src/app';
import { BookRepository } from '../../apps/catalog/src/books/book.repository';
import { migrate } from '../../apps/catalog/src/database/migrate';
import { createGateway, localServices } from '../../apps/gateway/src/app';
import { createSearch } from '../../apps/search/src/app';
import { consumeBooks } from '../../apps/search/src/consumer';
import { BookIndex } from '../../apps/search/src/index-store';
import { rebuild } from '../../apps/search/src/rebuild';

const pool = databasePool('catalog', 'library_test');
const fixtures = book.array().parse(JSON.parse(readFileSync('fixtures/books.json', 'utf8')));
const created: string[] = [];
const run = randomUUID();
const index = new BookIndex('library-test-' + run);
const servers: Server[] = [];
const batches: string[] = [];
let producer: Rabbit;
let consumer: Rabbit;
let catalog: string;
let gateway: Express;
let firstPass: Awaited<ReturnType<typeof rebuild>>;

async function listen(app: Express) {
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  await once(server, 'listening', { signal: AbortSignal.timeout(4000) });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected loopback listener');
  return 'http://127.0.0.1:' + address.port;
}

beforeAll(async () => {
  await transaction(pool, migrate);
  const books = new BookRepository(pool);
  for (const fixture of fixtures) {
    if (await books.create(fixture)) created.push(fixture.id);
  }
  expect(created).toHaveLength(6);
  // Only session verification is stubbed here. Identity tests exercise real librarian credentials.
  const auth = await listen(express().get('/internal/session', (_req, res) => res.json({ sub: run, role: 'librarian' })));
  const app = express();
  app.use('/internal/books/batch', (req, _res, next) => {
    batches.push(String(req.query.ids));
    next();
  });
  catalog = await listen(app.use(createApp(pool, auth)));
  const search = await listen(createSearch(index));
  gateway = createGateway({ ...localServices, catalog, auth }, search);
  firstPass = await rebuild(index, catalog, 2);
}, 45000);

afterAll(async () => {
  await Promise.all(servers.map(server => new Promise<void>(resolve => server.close(() => resolve()))));
  await consumer?.close();
  try {
    if (producer) {
      await producer.channel.deleteQueue(producer.queue);
      await producer.channel.deleteExchange(producer.exchange);
    }
    const deleted = await fetch(index.url, { method: 'DELETE', signal: AbortSignal.timeout(5000) });
    await deleted.body?.cancel();
    expect([200, 404]).toContain(deleted.status);
  } finally {
    await producer?.close();
    try {
      await pool.query('DELETE FROM catalog.books WHERE id=ANY($1::text[])', [created]);
    } finally {
      await pool.end();
    }
  }
});

it('keeps partial bootstrap results out of search while liveness stays healthy', async () => {
  const warming = request(createSearch(index, () => false));
  await warming.get('/health/live').expect(200);
  await warming.get('/health/ready').expect(503);
  await warming.get('/v1/search').expect(503);
});

it('bootstraps all six books in small pages and repeats a rebuild without duplicating documents', async () => {
  expect(firstPass).toEqual({ scanned: 6, applied: 6 });
  expect(await rebuild(index, catalog, 3)).toEqual({ scanned: 6, applied: 0 });
  await request(gateway).get('/v1/search').expect(200).expect({ items: fixtures, total: 6 });
  await request(gateway).get('/v1/search?q=Nira%20Shah&limit=1&offset=1')
    .expect(200).expect({ items: [fixtures[4]], total: 2 });
  await request(gateway).get('/v1/search?author=nira%20shah&title=THE%20LAST%20COPY')
    .expect(200).expect({ items: [fixtures[0]], total: 1 });
  await request(gateway).get('/v1/search?q=PostgreSQL&offset=2').expect(200).expect({ items: [], total: 2 });
});

it.each(['limit=0', 'limit=101', 'offset=9901', 'q=one&q=two', 'author=%20', 'title=', 'sort=score'])(
  'rejects invalid search parameters %s', async params => {
    await request(gateway).get('/v1/search?' + params).expect(400);
  },
);

it('batches book aliases once and composes REST pages and keyword results', async () => {
  const query = `query Read($id: ID!) {
    first:book(id:$id){title} again:book(id:$id){id} missing:book(id:"b99"){id}
    next:book(id:"b02"){title}
    books(limit:1,offset:1){total items{id}}
    searchBooks(query:"Nira Shah"){total items{id}}
  }`;
  const response = await request(gateway).post('/graphql').send({ query, variables: { id: 'b01' } }).expect(200);
  expect(response.body).toEqual({ data: {
    first: { title: fixtures[0]!.title }, again: { id: 'b01' }, missing: null, next: { title: fixtures[1]!.title },
    books: { total: 6, items: [{ id: 'b02' }] }, searchBooks: { total: 2, items: [{ id: 'b01' }, { id: 'b05' }] },
  } });
  expect(batches).toEqual(['b01,b99,b02']);
  await request(gateway).get('/internal/books').expect(404);
});

it('publishes a librarian edit and ignores older events, duplicate deliveries and a stale backfill', async () => {
  const old = fixtures[5]!;
  const edit = { title: 'Sunflowers', author: old.author, summary: old.summary };
  await request(gateway).put('/v1/books/b06').set('Authorization', 'Bearer ' + run)
    .set('X-Request-Id', run).send(edit).expect(200);
  const rows = await pool.query('SELECT event FROM catalog.outbox WHERE book_id=$1 ORDER BY version', [old.id]);
  const events = rows.rows.map(row => bookEvent.parse(row.event));
  expect(events).toHaveLength(2);
  expect(events[1]).toMatchObject({ correlationId: run, version: 2, data: { id: old.id, ...edit, revision: 2 } });

  producer = await openRabbit('test-' + run, 'search');
  consumer = await openRabbit(producer.exchange, 'search');
  const ack = jest.spyOn(consumer.channel, 'ack');
  await consumeBooks(consumer, index);
  const send = () => relayPending(pool, 'catalog', event => publishEvent(producer, event), old.id);
  expect(await send()).toBe(true);
  expect(await send()).toBe(true);
  expect(await send()).toBe(false);
  await publishEvent(producer, events[1]!);
  await publishEvent(producer, events[0]!);
  for (let i = 0; i < 80 && ack.mock.calls.length < 4; i++) await sleep(100);
  expect(ack).toHaveBeenCalledTimes(4);
  expect(await index.upsert(events[0]!.data)).toBe(false);
  await index.refresh();
  await request(gateway).get('/v1/search?q=Sunflowers').expect(200).expect({ items: [{ id: old.id, ...edit }], total: 1 });
  expect(await rebuild(index, catalog, 2)).toEqual({ scanned: 6, applied: 0 });
});

it('degrades only the search field on Elasticsearch connection failure and keeps Catalog readable', async () => {
  const address = await listen(express());
  const server = servers[servers.length - 1]!;
  server.close();
  await once(server, 'close');
  const offline = new BookIndex('offline', Number(new URL(address).port));
  const search = await listen(createSearch(offline));
  const api = request(createGateway({ ...localServices, catalog }, search));
  const rest = await api.get('/v1/search?q=books').expect(503);
  expect(rest.body.error.code).toBe('SEARCH_UNAVAILABLE');
  const result = await api.post('/graphql').send({ query: '{book(id:"b01"){id} searchBooks(query:"books"){total}}' }).expect(200);
  expect(result.body.data).toEqual({ book: { id: 'b01' }, searchBooks: null });
  expect(result.body.errors).toMatchObject([{ path: ['searchBooks'], extensions: { code: 'SEARCH_UNAVAILABLE' } }]);
  await api.get('/v1/books/b01').expect(200).expect(fixtures[0]!);
});
