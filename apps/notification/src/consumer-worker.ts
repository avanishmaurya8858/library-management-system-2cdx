import { databasePool, openRabbit, supervise } from '@library/runtime';
import { consume } from './consumer';

const pool = databasePool('notification', 'library_dev');
void supervise('notification', async signal => {
  const broker = await openRabbit();
  try {
    await consume(broker, pool);
    const stop = AbortSignal.any([signal, broker.signal]);
    if (!stop.aborted) await new Promise<void>(resolve => {
      stop.addEventListener('abort', () => resolve(), { once: true });
    });
  } finally {
    await broker.close();
  }
}).finally(() => pool.end());
