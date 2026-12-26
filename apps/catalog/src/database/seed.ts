import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PoolClient } from 'pg';
import { BookRepository } from '../books/book.repository';
import { book } from '../books/book';
import { runCommand } from './pool';

export async function seed(client: PoolClient) {
  const file = join(__dirname, '../../../../fixtures/books.json');
  const books = book.array().parse(JSON.parse(await readFile(file, 'utf8')));
  const repository = new BookRepository(client);
  for (const entry of books) await repository.create(entry);
}

if (require.main === module) void runCommand('seed', seed);
