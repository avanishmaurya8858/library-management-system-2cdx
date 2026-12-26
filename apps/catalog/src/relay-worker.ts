import { setTimeout as sleep } from 'node:timers/promises';
import { catalogExchange } from '@library/contracts';
import { databasePool, openRabbit, publishEvent, relayPending, supervise } from '@library/runtime';

const pool = databasePool('catalog', 'library_dev');
void supervise('catalog', async signal => {
  const broker = await openRabbit(catalogExchange, 'search');
  try {
    while (!signal.aborted && !broker.signal.aborted) {
      const sent = await relayPending(pool, 'catalog', event => publishEvent(broker, event));
      if (!sent) await sleep(300);
    }
  } finally {
    await broker.close();
  }
}).finally(() => pool.end());
