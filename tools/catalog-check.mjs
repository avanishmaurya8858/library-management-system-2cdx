import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const books = JSON.parse(readFileSync(new URL('../fixtures/books.json', import.meta.url), 'utf8'));
async function get(path, status = 200) {
  const response = await fetch('http://127.0.0.1:3004/v1/books' + path, {
    redirect: 'error', signal: AbortSignal.timeout(6000),
  });
  assert.equal(response.status, status, 'GET /v1/books' + path + ' expected ' + status + ', got ' + response.status);
  return response.json();
}
try {
  const first = await get('/b01');
  for (const field of ['id', 'title', 'author', 'summary']) assert.equal(first[field], books[0][field]);
  const seen = [];
  for (let offset = 0; offset < books.length; offset += 2) {
    const page = await get('?limit=2&offset=' + offset);
    assert.equal(page.total, books.length, 'Use the isolated six-book demo database.');
    assert.equal(page.items.length, 2);
    seen.push(...page.items.map(item => item.id));
  }
  assert.deepEqual(seen, books.map(book => book.id));
  await get('/b99', 404);
  await get('?limit=-1&offset=0', 400);
  console.log('PASS  ' + first.title + ' | six ordered titles | 404 missing title | 400 invalid limit');
} catch (error) {
  console.error('Catalog check failed. Start phase 01 on 127.0.0.1:3004 with the demo seed.');
  console.error(error.message, error.cause?.code ?? '');
  process.exitCode = 1;
}
