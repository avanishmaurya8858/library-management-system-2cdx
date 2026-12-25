import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { command } from '@library/runtime';
import { copy } from './inputs';

void command('borrowing', 'seed', async client => {
  const raw = await readFile(join(__dirname, '../../../fixtures/copies.json'), 'utf8');
  for (const { id, bookId } of copy.array().parse(JSON.parse(raw))) {
    await client.query(
      'INSERT INTO borrowing.copies(id,book_id) VALUES ($1,$2) ON CONFLICT(id) DO NOTHING',
      [id, bookId],
    );
  }
});
