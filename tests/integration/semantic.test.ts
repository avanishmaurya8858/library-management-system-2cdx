import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import request from 'supertest';
import { book, type SourceBook } from '@library/contracts';
import { createGateway, localServices } from '../../apps/gateway/src/app';
import { createSearch } from '../../apps/search/src/app';
import { DeterministicProvider, type EmbeddingProvider } from '../../apps/search/src/embeddings';
import { BookIndex } from '../../apps/search/src/index-store';

const books: SourceBook[] = book.array().parse(JSON.parse(readFileSync('fixtures/books.json', 'utf8')))
  .map(entry => ({ ...entry, revision: 1 }));
const source = books[0]!;
const indices = new Set<string>();

async function create(provider: EmbeddingProvider, name = 'library-test-' + randomUUID()) {
  const index = new BookIndex(name, undefined, provider);
  indices.add(index.url);
  await index.ensure();
  return index;
}

afterEach(async () => {
  for (const url of indices) {
    const deleted = await fetch(url, { method: 'DELETE', signal: AbortSignal.timeout(5000) });
    await deleted.body?.cancel();
    expect([200, 404]).toContain(deleted.status);
  }
  indices.clear();
});

async function stored(index: BookIndex) {
  const response = await fetch(index.url + '/_doc/' + source.id, { signal: AbortSignal.timeout(4000) });
  expect(response.status).toBe(200);
  return (await response.json())._source;
}

it('uses the configured mapping and persists cached vectors across restarts, revisions and model migrations', async () => {
  const name = 'library-test-' + randomUUID();
  const embed = jest.fn().mockResolvedValue([1, 0]);
  const provider = { version: 'first', dimensions: 2, embed };
  const first = await create(provider, name);
  expect(await first.upsert(source)).toBe(true);
  expect(await first.upsert({ ...source, id: 'b77' })).toBe(true);
  const restarted = await create(provider, name);
  expect(await restarted.upsert(source)).toBe(false);
  expect(await restarted.upsert({ ...source, revision: 2 })).toBe(true);
  expect(embed).toHaveBeenCalledTimes(1);
  const changed = { ...source, revision: 3, author: 'Changed author' };
  expect(await restarted.upsert(changed)).toBe(true);
  expect(embed).toHaveBeenCalledTimes(2);
  expect(await restarted.upsert(source)).toBe(false);
  expect(embed).toHaveBeenCalledTimes(2);
  const second = await create({ version: 'second', dimensions: 3, embed: async () => [0, 0, 1] }, name);
  expect(second.url).not.toBe(first.url);
  expect(await second.upsert(changed)).toBe(true);
  expect(await stored(second)).toMatchObject({ model: 'second', embedding: [0, 0, 1] });
  expect(await stored(first)).toMatchObject({ model: 'first', embedding: [1, 0], revision: 3 });
  const mapping = await fetch(second.url + '/_mapping', { signal: AbortSignal.timeout(4000) });
  const [settings] = Object.values(await mapping.json());
  expect(settings).toMatchObject({ mappings: { properties: { embedding: { type: 'dense_vector', dims: 3 } } } });
});

it('rejects an older embedding that finishes after the next revision has committed', async () => {
  let signalStarted!: () => void;
  let finish!: (vector: number[]) => void;
  const started = new Promise<void>(resolve => { signalStarted = resolve; });
  const slow = new Promise<number[]>(resolve => { finish = resolve; });
  const index = await create({
    version: 'race', dimensions: 2,
    embed: async text => {
      if (text.includes(source.title)) {
        signalStarted();
        return slow;
      }
      return [0, 1];
    },
  });
  const old = index.upsert(source);
  await started;
  try {
    expect(await index.upsert({ ...source, revision: 2, title: 'Latest' })).toBe(true);
  } finally {
    finish([1, 0]);
  }
  expect(await old).toBe(false);
  expect(await stored(index)).toMatchObject({ title: 'Latest', revision: 2, embedding: [0, 1] });
});

it('falls back for missing and failed embeddings, removes stale vectors, and repairs an unchanged revision', async () => {
  let offline = false;
  const index = await create({
    version: 'outage', dimensions: 2,
    embed: async () => {
      if (offline) throw new Error('offline');
      return [1, 0];
    },
  });
  await index.upsert(source);
  await index.upsert(books[4]!);
  await index.refresh();
  offline = true;
  expect(await index.semantic('PostgreSQL', 3)).toMatchObject({ mode: 'KEYWORD', model: null, items: expect.any(Array) });
  const edit = { ...source, title: 'Database Locks', revision: 2 };
  await index.upsert(edit);
  await index.refresh();
  const record = await stored(index);
  expect(record.title).toBe(edit.title);
  expect(record).not.toHaveProperty('embedding');
  expect(record).not.toHaveProperty('model');
  const fallback = await index.recommendations(source.id, 3);
  expect(fallback).toMatchObject({ mode: 'KEYWORD', model: null });
  expect(fallback?.items.map(item => item.id)).toEqual(['b05']);
  offline = false;
  const partial = await index.semantic('Database', 3);
  expect(partial.mode).toBe('KEYWORD');
  expect(partial.items.map(item => item.id)).toEqual(['b01']);
  expect(await index.upsert(edit)).toBe(true);
  await index.refresh();
  expect((await index.semantic('Database', 3)).mode).toBe('VECTOR');
  expect(await index.upsert({ ...source, revision: 3 })).toBe(true);
  expect((await stored(index)).revision).toBe(3);
});

it('composes public GraphQL results, keeps vectors private and excludes the source before ranking', async () => {
  const index = await create(new DeterministicProvider());
  for (const entry of books) await index.upsert(entry);
  await index.refresh();
  const app = createSearch(index);
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening', { signal: AbortSignal.timeout(4000) });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected HTTP listener');
    const gateway = createGateway(localServices, 'http://127.0.0.1:' + address.port);
    const query = `query ($id:ID!) {
      semanticSearch(query:"Windowsill Basil",limit:2) {mode model items{id}}
      recommendations(bookId:$id,limit:5){mode items{id}}
      unknown:recommendations(bookId:"b99"){mode}
    }`;
    const result = await request(gateway).post('/graphql').send({ query, variables: { id: 'b06' } }).expect(200);
    expect(result.body.errors).toBeUndefined();
    expect(result.body.data.semanticSearch).toMatchObject({ mode: 'VECTOR', model: 'simulated-hash-v1' });
    expect(result.body.data.semanticSearch.items).toHaveLength(2);
    const related = result.body.data.recommendations;
    expect(related.mode).toBe('VECTOR');
    expect(related.items).toHaveLength(5);
    expect(related.items).not.toContainEqual({ id: 'b06' });
    expect(result.body.data.unknown).toBeNull();
    const rest = await request(server).get('/v1/search/semantic?q=Windowsill').expect(200);
    expect(rest.body.items.every((item: unknown) => book.safeParse(item).success)).toBe(true);
    await request(server).get('/v1/search/semantic?q=a&q=b').expect(400);
    await request(server).get('/v1/recommendations?bookId=b01&limit=11').expect(400);
    await request(server).get('/v1/recommendations?bookId=b99').expect(404);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
