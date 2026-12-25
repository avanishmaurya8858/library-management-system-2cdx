import { setTimeout as sleep } from 'node:timers/promises';
import { databasePool, openRabbit, publishLoan, supervise } from '@library/runtime';
import { relayOne } from './relay';

const pool = databasePool('borrowing', 'library_dev');
void supervise('borrowing', async signal => {
  const broker = await openRabbit();
  try {
    while (!signal.aborted && !broker.signal.aborted) {
      const sent = await relayOne(pool, event => publishLoan(broker, event));
      if (!sent) await sleep(300);
    }
  } finally {
    await broker.close();
  }
}).finally(() => pool.end());
