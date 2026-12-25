import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PoolClient } from 'pg';
import { book } from '../books/book';
import { runCommand } from './pool';

export async function seed(client: PoolClient) {
  const file = join(__dirname, '../../../../fixtures/books.json');
  const books = book.array().parse(JSON.parse(await readFile(file, 'utf8')));
  for (const { id, title, author, summary } of books) {
    await client.query(
      `INSERT INTO catalog.books (id, title, author, summary)
       VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING`,
      [id, title, author, summary],
    );
  }
}

if (require.main === module) void runCommand('seed', seed);
