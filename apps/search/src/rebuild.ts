import { randomUUID } from 'node:crypto';
import { localUrl, sourceBook } from '@library/contracts';
import { log } from '@library/runtime';
import { BookIndex } from './index-store';

export async function rebuild(index: BookIndex, catalog = localUrl('catalog'), limit = 50, signal?: AbortSignal) {
  await index.ensure();
  const requestId = randomUUID();
  let after = '';
  let scanned = 0;
  let applied = 0;
  while (true) {
    signal?.throwIfAborted();
    const query = new URLSearchParams({ limit: String(limit) });
    if (after) query.set('after', after);
    const response = await fetch(catalog + '/internal/books?' + query, {
      headers: { 'x-request-id': requestId }, signal: AbortSignal.timeout(4000), redirect: 'error',
    });
    const body = await response.json();
    if (!response.ok) throw new Error('Catalog page unavailable');
    const items = sourceBook.array().max(limit).parse(body.items);
    for (const item of items) {
      signal?.throwIfAborted();
      if (item.id <= after) throw new Error('Catalog cursor did not advance');
      if (await index.upsert(item)) applied++;
      scanned++;
      after = item.id;
    }
    if (items.length < limit) break;
  }
  await index.refresh();
  log('search', 'rebuild.complete', { requestId, scanned, applied });
  return { scanned, applied };
}

if (require.main === module) {
  const index = new BookIndex();
  void rebuild(index).catch(() => {
    log('search', 'rebuild.failed');
    process.exitCode = 1;
  }).finally(() => index.close());
}
