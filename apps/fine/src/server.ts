import { databasePool, serve } from '@library/runtime';
import { createFine } from './app';
import { runWorkers } from './workers';

const pool = databasePool('fine', 'library_dev');
const stop = new AbortController();
const workers = runWorkers(pool, stop.signal);
serve('fine', createFine(pool), async () => {
  stop.abort();
  await workers;
  await pool.end();
});
