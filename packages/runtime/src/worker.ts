import { setTimeout as sleep } from 'node:timers/promises';
import { errorCode, log } from './http';

export async function supervise(name: string, run: (signal: AbortSignal) => Promise<void>) {
  const stop = new AbortController();
  const shutdown = () => stop.abort();
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  while (!stop.signal.aborted) {
    try {
      await run(stop.signal);
    } catch (error) {
      log(name, 'worker.failed', { code: errorCode(error) });
    }
    if (!stop.signal.aborted) await sleep(2000);
  }
}
