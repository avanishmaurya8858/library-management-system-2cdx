import { createHash } from 'node:crypto';
import type { Book } from '@library/contracts';
import { setting } from '@library/runtime';
import { LocalMiniLM } from './local-model';

export interface EmbeddingProvider {
  readonly version: string;
  readonly dimensions: number;
  embed(text: string): Promise<number[]>;
  close?(): Promise<void>;
}

export const digest = (text: string) => createHash('sha256').update(text).digest('hex');
export const publicText = ({ title, author, summary }: Book) => [title, author, summary].join('\n');

// Offline feature hashing for plumbing tests. It has no learned semantics.
export class DeterministicProvider implements EmbeddingProvider {
  readonly version = 'simulated-hash-v1';
  readonly dimensions = 256;

  async embed(text: string) {
    const vector = Array<number>(this.dimensions).fill(0);
    for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [text]) {
      const slot = Number.parseInt(digest(word).slice(0, 2), 16);
      vector[slot] = vector[slot]! + 1;
    }
    return vector;
  }
}

export function createEmbeddingProvider(
  name = process.env.NODE_ENV === 'test' ? 'deterministic' : setting('EMBEDDING_PROVIDER', 'deterministic'),
): EmbeddingProvider {
  if (name === 'deterministic') return new DeterministicProvider();
  if (name === 'local') return new LocalMiniLM();
  throw new Error('Unknown embedding provider');
}

// Cache in-flight work too. Evict failures so the next request can recover.
// The persistent document cache lives alongside the source revision in Elasticsearch.
export class Embeddings {
  private readonly cache = new Map<string, Promise<number[]>>();
  constructor(readonly provider: EmbeddingProvider, private readonly timeoutMs = 2000) {}

  async get(text: string) {
    const key = this.provider.version + ':' + digest(text);
    const hit = this.cache.get(key);
    if (hit) return hit;
    if (this.cache.size >= 256) this.cache.delete(this.cache.keys().next().value!);
    const deadline = AbortSignal.timeout(this.timeoutMs);
    const timeout = new Promise<never>((_, reject) => {
      deadline.addEventListener('abort', () => reject(deadline.reason), { once: true });
    });
    const pending = Promise.race([this.provider.embed(text), timeout]).then(vector => {
      if (vector.length !== this.provider.dimensions || !vector.every(Number.isFinite) ||
          !vector.some(value => value !== 0)) throw new Error('Invalid embedding');
      return vector;
    });
    this.cache.set(key, pending);
    try {
      return await pending;
    } catch (error) {
      if (this.cache.get(key) === pending) this.cache.delete(key);
      throw error;
    }
  }
}
