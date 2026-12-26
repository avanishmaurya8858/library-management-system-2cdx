import request from 'supertest';
import { createGateway } from '../../apps/gateway/src/app';
import { prepare } from '../../apps/gateway/src/graphql';
import {
  createEmbeddingProvider, DeterministicProvider, Embeddings, publicText,
} from '../../apps/search/src/embeddings';
import { compare } from '../../apps/search/src/evaluate';

it('defaults to offline feature hashing and only selects MiniLM explicitly', async () => {
  const provider = createEmbeddingProvider();
  expect(provider).toBeInstanceOf(DeterministicProvider);
  expect(await provider.embed('Garden herbs')).toEqual(await provider.embed('garden HERBS'));
  expect(createEmbeddingProvider('local').dimensions).toBe(384);
  expect(() => createEmbeddingProvider('unknown')).toThrow('Unknown embedding provider');
});

it('selects only the three public text fields for the model', () => {
  const record = {
    id: 'b42', revision: 10, memberId: 'private', correlationId: 'trace',
    title: 'Roses', author: 'Writer', summary: 'Growing flowers',
  };
  expect(publicText(record)).toBe('Roses\nWriter\nGrowing flowers');
});

it('coalesces concurrent work, separates content and version, and evicts failed jobs', async () => {
  const embed = jest.fn().mockResolvedValue([1, 0]);
  const provider = { version: 'test-v1', dimensions: 2, embed };
  const cache = new Embeddings(provider);
  await Promise.all([cache.get('same'), cache.get('same')]);
  await cache.get('same');
  expect(embed).toHaveBeenCalledTimes(1);
  await cache.get('changed');
  provider.version = 'test-v2';
  await cache.get('changed');
  expect(embed).toHaveBeenCalledTimes(3);
  embed.mockRejectedValueOnce(new Error('unavailable'));
  await expect(cache.get('retry')).rejects.toThrow();
  expect(await cache.get('retry')).toEqual([1, 0]);
  expect(embed).toHaveBeenCalledTimes(5);
});

it.each([[[0, 0]], [[NaN, 1]], [[1, Infinity]], [[1]], [[1, 0, 0]]])(
  'rejects malformed or unusable vectors %j', async vector => {
    const cache = new Embeddings({ version: 'invalid', dimensions: 2, embed: async () => vector });
    await expect(cache.get('book')).rejects.toThrow('Invalid embedding');
  },
);

it('bounds waiting for a stalled adapter and permits a retry', async () => {
  const embed = jest.fn().mockReturnValueOnce(new Promise(() => {})).mockResolvedValue([1, 1]);
  const cache = new Embeddings({ version: 'slow', dimensions: 2, embed }, 30);
  await expect(cache.get('title')).rejects.toMatchObject({ name: 'TimeoutError' });
  expect(await cache.get('title')).toEqual([1, 1]);
});

it('requires every expected title in the first three and separates unsupported fixtures', () => {
  expect(compare(['b01', 'b05'], ['b01', 'b03', 'b02', 'b05'])).toMatchObject({ all: false, hits: ['b01'] });
  expect(compare(['b01', 'b05'], ['b05', 'b03', 'b01']).all).toBe(true);
  expect(compare([], ['b05'])).toEqual({ top3: ['b05'], unsupported: true });
});

it.each([
  '{semanticSearch(query:" "){mode}}',
  '{recommendations(bookId:"../bad"){mode}}',
  '{recommendations(bookId:"b01", limit:11){mode}}',
  '{semanticSearch(query:"book", limit:0){mode}}',
  '{semanticSearch(query:"book"){items{embedding}}}',
])('rejects unsafe discovery queries before dispatch %s', async query => {
  await request(createGateway()).post('/graphql').send({ query }).expect(400);
});

it('counts semantic and recommendation pages toward the existing aggregate GraphQL limit', () => {
  const query = `query ($n:Int!) {
    books(limit:100){total} searchBooks(limit:90){total}
    semanticSearch(query:"plants", limit:$n){mode}
    recommendations(bookId:"b06", limit:5){mode}
  }`;
  expect(() => prepare({ query, variables: { n: 5 } })).not.toThrow();
  expect(() => prepare({ query, variables: { n: 6 } })).toThrow('budget');
});
