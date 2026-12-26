import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { bookEvent, searchArgs } from '@library/contracts';
import { createGateway } from '../../apps/gateway/src/app';
import { prepare } from '../../apps/gateway/src/graphql';
import { searchBody } from '../../apps/search/src/index-store';

it('binds the book event to the same ID and revision as its snapshot', () => {
  const event = {
    type: 'BookUpserted.v1', eventId: randomUUID(), aggregateId: 'b01', version: 2,
    occurredAt: new Date().toISOString(), correlationId: randomUUID(),
    data: { id: 'b01', title: 'A', author: 'B', summary: 'C', revision: 2 },
  };
  expect(bookEvent.parse(event)).toEqual(event);
  expect(bookEvent.safeParse({ ...event, aggregateId: 'b02' }).success).toBe(false);
  expect(bookEvent.safeParse({ ...event, version: 1 }).success).toBe(false);
});

it('weights title and author, filters exact fields and breaks score ties by stable ID', () => {
  const body = searchBody(searchArgs.parse({ query: ' index ', author: 'Nira Shah', title: 'The Last Copy' }));
  expect(body.query.bool.must).toEqual([
    { multi_match: { query: 'index', fields: ['title^4', 'author^3', 'summary'], operator: 'and' } },
  ]);
  expect(body.query.bool.filter).toEqual([
    { term: { 'author.exact': 'Nira Shah' } }, { term: { 'title.exact': 'The Last Copy' } },
  ]);
  expect(body.sort).toEqual([{ _score: 'desc' }, { id: 'asc' }]);
});

const gateway = createGateway();
it.each([
  '{ book(', 'mutation { book(id:"b01") { title } }', '{ __schema { types { name } } }',
  '{ book(id:"unexpected") { id } }', '{ books(limit:101) { total } }',
  '{ searchBooks(offset:9901) { total } }', '{ searchBooks(query:" ") { total } }',
  'query A { books { total } } query B { books { total } }',
  '{ ...loop } fragment loop on Query { ...loop }',
  '{ books { items { revision } } }',
])('rejects invalid GraphQL before dispatch %s', async query => {
  const response = await request(gateway).post('/graphql').send({ query }).expect(400);
  expect(response.body.errors[0].extensions.code).toBeDefined();
  expect(response.body.data).toBeUndefined();
});

it('bounds aliases, expanded fragments and combined page sizes including variable values', async () => {
  const aliases = Array.from({ length: 11 }, (_, i) => 'b' + i + ':book(id:"b01"){title}');
  const pages = 'query Pages($n:Int!){ ...first b:books(limit:$n){total} c:searchBooks(limit:$n){total} }' +
    ' fragment first on Query { a:books(limit:$n){total} }';
  expect(() => prepare({ query: pages, variables: { n: 66 } })).not.toThrow();
  for (const query of [
    '{' + aliases.join(' ') + '}',
    '{books { items {' + '...fields '.repeat(20) + '} }} fragment fields on Book { id title author summary }',
    pages,
  ]) {
    const response = await request(gateway).post('/graphql').send({ query, variables: { n: 67 } }).expect(400);
    expect(response.body.errors[0].extensions.code).toBe('QUERY_LIMIT');
  }
});
