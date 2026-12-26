import { once } from 'node:events';
import type { Response } from 'express';
import { askEvent, type AskEvent } from '@library/contracts';

export function streamSignal(res: Response, timeoutMs: number) {
  const disconnected = new AbortController();
  if (res.destroyed) disconnected.abort();
  else res.once('close', () => disconnected.abort());
  return AbortSignal.any([disconnected.signal, AbortSignal.timeout(timeoutMs)]);
}

export function startStream(res: Response) {
  res.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-store, no-transform',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
}

export function frame(item: AskEvent) {
  const { event, data } = askEvent.parse(item);
  return 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n';
}

export async function writeEvent(res: Response, item: AskEvent, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!res.write(frame(item))) await once(res, 'drain', { signal });
}

export function endStream(res: Response, item: Extract<AskEvent, { event: 'done' | 'error' }>) {
  if (!res.destroyed && !res.writableEnded) res.end(frame(item));
}
