import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { book, bookId } from '@library/contracts';
import { createEmbeddingProvider } from './embeddings';
import { BookIndex } from './index-store';
import { prepareLocalModel } from './local-model';

const read = async (file: string) => JSON.parse(await readFile(join(__dirname, '../../../fixtures', file), 'utf8'));
const example = z.strictObject({ question: z.string(), expectedBookIds: bookId.array() });

export function compare(expected: string[], ranked: string[]) {
  const top3 = ranked.slice(0, 3);
  if (!expected.length) return { top3, unsupported: true };
  const hits = expected.filter(id => top3.includes(id));
  return { top3, hits, all: hits.length === expected.length };
}

async function deleteEvaluationIndex(url: string) {
  const deleted = await fetch(url, { method: 'DELETE', signal: AbortSignal.timeout(5000), redirect: 'error' });
  await deleted.body?.cancel();
  if (!deleted.ok && deleted.status !== 404) throw new Error('Evaluation cleanup failed');
}

async function evaluate(local: boolean) {
  const books = book.array().parse(await read('books.json'));
  const examples = example.array().parse(await read('questions.json'));
  if (local) await prepareLocalModel(true);
  const provider = createEmbeddingProvider(local ? 'local' : 'deterministic');
  console.log(local ? 'Local CPU inference' : 'SIMULATED plumbing only', provider.version);
  const index = new BookIndex('library-evaluation-' + randomUUID(), undefined, provider);
  try {
    await index.ensure();
    for (const entry of books) await index.upsert({ ...entry, revision: 1 });
    await index.refresh();

    async function rank(query: string) {
      const keyword = await index.search({ query, offset: 0, limit: 3 });
      const vector = await index.semantic(query, 3);
      if (vector.mode !== 'VECTOR') throw new Error('Keyword fallback cannot be scored as a vector result');
      return { keyword: keyword.items.map(item => item.id), vector: vector.items.map(item => item.id) };
    }

    let supported = 0;
    let keywordAll = 0;
    let vectorAll = 0;
    for (const [i, { question, expectedBookIds }] of examples.entries()) {
      const ranked = await rank(question);
      const keyword = compare(expectedBookIds, ranked.keyword);
      const vector = compare(expectedBookIds, ranked.vector);
      console.log(JSON.stringify({ fixture: i + 1, expectedBookIds, keyword, vector }));
      if (expectedBookIds.length) {
        supported++;
        if (keyword.all) keywordAll++;
        if (vector.all) vectorAll++;
      }
    }
    console.log(JSON.stringify({ supported, keywordAll, vectorAll, unsupported: examples.length - supported }));
    console.log('Unsupported candidates are false positives if treated as evidence.');
    for (const term of ['PostgreSQL', 'gardening']) console.log(term, await rank(term));
    const related = await index.recommendations('b01', 3);
    if (related?.mode !== 'VECTOR' || related.items.some(item => item.id === 'b01')) {
      throw new Error('Recommendation check failed');
    }
    console.log('Related to b01', related.items.map(item => item.id));
  } finally {
    // Only the random index allocated above belongs to this run.
    await Promise.all([index.close(), deleteEvaluationIndex(index.url)]);
  }
}

if (require.main === module) void evaluate(process.argv.includes('--local')).catch(error => {
  console.error('Evaluation failed', error instanceof Error ? error.name : 'Unknown error');
  process.exitCode = 1;
});
