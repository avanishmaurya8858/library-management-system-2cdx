import { databasePool, serve } from '@library/runtime';
import { createReport } from './app';
import { runWorkers } from './consumer';

const pool = databasePool('report', 'library_dev');
const stop = new AbortController();
const workers = runWorkers(pool, stop.signal);
serve('report', createReport(pool), async () => {
  stop.abort();
  await workers;
  await pool.end();
});
