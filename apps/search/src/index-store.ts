import { z } from 'zod';
import { networkHost, book, sourceBook, type SearchArgs, type SourceBook, type DiscoveryResult } from '@library/contracts';
import { localPort, log } from '@library/runtime';
import { createEmbeddingProvider, digest, Embeddings, publicText } from './embeddings';

const exactText = {
  type: 'text', fields: { exact: { type: 'keyword', normalizer: 'lowercase', ignore_above: 512 } },
};
const definition = (dimensions: number) => ({
  settings: { number_of_shards: 1, number_of_replicas: 0 },
  mappings: {
    dynamic: 'strict',
    properties: {
      id: { type: 'keyword' }, title: exactText, author: exactText,
      summary: { type: 'text' }, revision: { type: 'integer' },
      contentHash: { type: 'keyword' }, model: { type: 'keyword' },
      embedding: { type: 'dense_vector', dims: dimensions, index: true, similarity: 'cosine' },
    },
  },
});
const storedBook = sourceBook.extend({
  contentHash: z.string(), model: z.string().optional(), embedding: z.array(z.number()).optional(),
});
const results = z.object({
  timed_out: z.literal(false),
  _shards: z.object({ failed: z.literal(0) }),
  hits: z.object({
    total: z.object({ value: z.int().nonnegative(), relation: z.literal('eq') }),
    hits: z.array(z.object({ _source: book })),
  }),
});

export function searchBody({ query, title, author, limit, offset }: SearchArgs) {
  const filter = [];
  if (author) filter.push({ term: { 'author.exact': author } });
  if (title) filter.push({ term: { 'title.exact': title } });
  return {
    size: limit, from: offset, track_total_hits: true, timeout: '1500ms',
    _source: ['id', 'title', 'author', 'summary'],
    query: { bool: {
      must: query ? [{ multi_match: { query, fields: ['title^4', 'author^3', 'summary'], operator: 'and' } }] : [],
      filter,
    } },
    sort: [{ _score: 'desc' }, { id: 'asc' }],
  };
}

export class BookIndex {
  readonly url: string;
  private readonly embeddings: Embeddings;
  constructor(name = 'library-books-v2', port = localPort('ELASTICSEARCH_PORT', 9200),
    private readonly provider = createEmbeddingProvider()) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error('Invalid index name');
    this.embeddings = new Embeddings(provider);
    // A change in weights, preprocessing or dimensions gets a separate index.
    const modelKey = digest(provider.version + ':' + provider.dimensions).slice(0, 24);
    this.url = 'http://' + networkHost('elasticsearch') + ':' + port + '/' + name + '-' + modelKey;
  }

  async close() {
    await this.provider.close?.();
  }

  private request(method: string, path: string, body?: unknown, timeout = 3000, signal?: AbortSignal) {
    return fetch(this.url + path, {
      method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
      redirect: 'error',
    });
  }

  async ready() {
    const response = await this.request('HEAD', '');
    if (!response.ok) throw new Error('Index unavailable');
  }

  async ensure() {
    const found = await this.request('HEAD', '');
    if (found.ok) return;
    if (found.status !== 404) throw new Error('Index unavailable');
    const response = await this.request('PUT', '', definition(this.provider.dimensions), 15000);
    const result = await response.json();
    if (!response.ok && result.error?.type !== 'resource_already_exists_exception') {
      throw new Error('Index creation failed');
    }
  }

  private async current(id: string) {
    const response = await this.request('GET', '/_doc/' + id);
    const body = await response.json();
    if (response.status === 404 && body.found === false) return;
    if (!response.ok) throw new Error('Document unavailable');
    return storedBook.parse(body._source);
  }

  private async tryEmbedding(text: string) {
    try {
      return await this.embeddings.get(text);
    } catch {
      log('search', 'embedding.unavailable', { model: this.provider.version });
      return undefined;
    }
  }

  async upsert(source: SourceBook) {
    const previous = await this.current(source.id);
    if (previous && previous.revision > source.revision) return false;
    const text = publicText(source);
    const contentHash = digest(text);
    const sameRevision = previous?.revision === source.revision;
    const unchanged = previous?.contentHash === contentHash;
    const cached = unchanged && previous.model === this.provider.version ? previous.embedding : undefined;
    if (sameRevision && (cached || !unchanged)) return false;

    // On failure replace a changed document with keyword-only data. Never carry
    // the previous vector across a text change. A rebuild can repair this revision.
    const embedding = cached ?? await this.tryEmbedding(text);
    if (sameRevision && !embedding) return false;
    const document = { ...source, contentHash, embedding, model: embedding ? this.provider.version : undefined };
    // Equal versions are allowed only to fill a missing vector on identical content.
    // Elasticsearch still rejects a delayed result after a newer edit has committed.
    const policy = sameRevision ? 'external_gte' : 'external';
    const path = '/_doc/' + source.id + '?version_type=' + policy + '&version=' + source.revision;
    const response = await this.request('PUT', path, document);
    const result = await response.json();
    if (response.status === 409 && result.error?.type === 'version_conflict_engine_exception') return false;
    if (!response.ok) throw new Error('Index write failed');
    return true;
  }

  async refresh() {
    const response = await this.request('POST', '/_refresh', undefined, 10000);
    const result = await response.json();
    if (!response.ok || result._shards?.failed !== 0) throw new Error('Index refresh failed');
  }

  private async retrieve(request: object, signal?: AbortSignal) {
    const response = await this.request('POST', '/_search', request, 2200, signal);
    const body = await response.json();
    if (!response.ok) throw new Error('Search unavailable');
    const { hits } = results.parse(body);
    return {
      page: { items: hits.hits.map(hit => hit._source), total: hits.total.value },
      incomplete: body.aggregations?.coverage?.missing?.doc_count > 0,
    };
  }

  async search(input: SearchArgs) {
    return (await this.retrieve(searchBody(input))).page;
  }

  async candidates(question: string, keywords: string[], signal: AbortSignal) {
    if (!keywords.length) return [];
    signal.throwIfAborted();
    const vector = await this.tryEmbedding(question);
    signal.throwIfAborted();
    const base = searchBody({ offset: 0, limit: 3 });
    const lexical = await this.retrieve({
      ...base, query: { multi_match: { query: keywords.join(' '), fields: ['title^4', 'summary'] } },
    }, signal);
    if (!vector) return lexical.page.items;
    const semantic = await this.discover(question, 3, vector, undefined, signal);
    return [...semantic.items, ...lexical.page.items];
  }

  async semantic(query: string, limit: number) {
    return this.discover(query, limit, await this.tryEmbedding(query));
  }

  async recommendations(id: string, limit: number) {
    const source = await this.current(id);
    if (!source) return;
    return this.discover(publicText(source), limit, source.embedding, id);
  }

  private async discover(text: string, limit: number, vector?: number[], exclude?: string, signal?: AbortSignal): Promise<DiscoveryResult> {
    const model = this.provider.version;
    const must_not = exclude ? [{ term: { id: exclude } }] : [];
    const base = searchBody({ limit, offset: 0, query: text });
    if (vector) {
      // Check coverage in the same snapshot. A partial vector index could
      // otherwise silently omit exactly the books updated during an outage.
      const missing = { filter: { bool: { must_not: { term: { model } } } } };
      const { page, incomplete } = await this.retrieve({
        size: limit, _source: base._source, timeout: base.timeout, sort: base.sort,
        knn: {
          field: 'embedding', query_vector: vector, k: limit, num_candidates: 100,
          filter: { bool: { filter: { term: { model } }, must_not } },
        },
        aggs: { coverage: { global: {}, aggs: { missing } } },
      }, signal);
      if (!incomplete) return { items: page.items, mode: 'VECTOR', model };
    }

    const query = exclude ? { bool: {
      must_not, must: { more_like_this: {
        fields: ['title', 'author', 'summary'], like: text, min_term_freq: 1, min_doc_freq: 1, minimum_should_match: '1',
      } },
    } } : base.query;
    const { page } = await this.retrieve({ ...base, query }, signal);
    return { items: page.items, mode: 'KEYWORD', model: null };
  }
}
