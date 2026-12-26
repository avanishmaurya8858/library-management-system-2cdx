import type { RequestHandler } from 'express';
import { askInput, readAnswer } from '@library/contracts';
import { endStream, fail, startStream, streamSignal, writeEvent } from '@library/runtime';

export function forwardAsk(search: string): RequestHandler {
  return async (req, res) => {
    const input = askInput.safeParse(req.body);
    if (!input.success) return fail(res, 400, 'INVALID_QUESTION', 'Expected a question of 1 to 200 characters');
    const signal = streamSignal(res, 25000);
    try {
      const response = await fetch(search + '/v1/ask', {
        method: 'POST', signal, redirect: 'error', body: JSON.stringify(input.data),
        headers: {
          'Content-Type': 'application/json', Accept: 'text/event-stream',
          authorization: req.get('authorization')!, 'x-request-id': String(res.getHeader('X-Request-Id')),
        },
      });
      if (!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
        await response.body?.cancel();
        if (response.status === 429) return fail(res, 429, 'ASK_BUDGET_EXCEEDED', 'Member usage limit reached');
        if (response.status === 401) return fail(res, 401, 'UNAUTHORIZED', 'Invalid or expired credentials');
        return fail(res, 503, 'ASK_UNAVAILABLE', 'Catalog answers unavailable');
      }
      startStream(res);
      for await (const item of readAnswer(response.body)) {
        if (item.event === 'done' || item.event === 'error') return endStream(res, item);
        await writeEvent(res, item, signal);
      }
    } catch {
      if (res.destroyed) return;
      if (!res.headersSent) return fail(res, 503, 'ASK_UNAVAILABLE', 'Catalog answers unavailable');
      endStream(res, { event: 'error', data: { code: signal.aborted ? 'DEADLINE_EXCEEDED' : 'STREAM_INTERRUPTED' } });
    }
  };
}
