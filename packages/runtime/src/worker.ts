import { setTimeout as sleep } from 'node:timers/promises';
import { errorCode, log } from './http';

export async function supervise(name: string, run: (signal: AbortSignal) => Promise<void>, signal?: AbortSignal) {
  const stop = new AbortController();
  const shutdown = () => stop.abort();
  if (!signal) {
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    signal = stop.signal;
  }
  while (!signal.aborted) {
    try {
      await run(signal);
    } catch (error) {
      log(name, 'worker.failed', { code: errorCode(error) });
    }
    if (!signal.aborted) await sleep(2000);
  }
}
