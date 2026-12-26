import { z } from 'zod';
import { bookId } from './books';

export const askInput = z.strictObject({
  question: z.string().trim().min(1).max(200).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u),
});
export const askEvent = z.discriminatedUnion('event', [
  z.strictObject({
    event: z.literal('sources'),
    data: z.strictObject({
      sources: z.array(z.strictObject({ id: bookId, title: z.string().max(120) })).max(3),
      provider: z.enum(['offline', 'flan-t5']),
    }),
  }),
  z.strictObject({
    event: z.literal('delta'),
    data: z.strictObject({ text: z.string().min(1).max(640), bookId: bookId.optional() }),
  }),
  z.strictObject({
    event: z.literal('done'),
    data: z.strictObject({
      citations: bookId.array().max(3), abstained: z.boolean(),
      inputTokens: z.int().nonnegative(), outputTokens: z.int().nonnegative(),
    }),
  }),
  z.strictObject({
    event: z.literal('error'),
    data: z.strictObject({ code: z.enum(['ANSWER_FAILED', 'INVALID_EVIDENCE', 'DEADLINE_EXCEEDED', 'STREAM_INTERRUPTED']) }),
  }),
]);
export type AskEvent = z.infer<typeof askEvent>;

// The Search wire format has one JSON data line per event. Buffer only an
// incomplete frame and decode across arbitrary UTF-8 and TCP boundaries.
export async function* readAnswer(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '';
  let started = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) throw new Error('Missing terminal event');
      pending = (pending + decoder.decode(value, { stream: true })).replaceAll('\r\n', '\n');
      let boundary;
      while ((boundary = pending.indexOf('\n\n')) !== -1) {
        if (boundary > 8192) throw new Error('Oversized frame');
        const frame = /^event: (\w+)\ndata: (.+)$/.exec(pending.slice(0, boundary));
        pending = pending.slice(boundary + 2);
        if (!frame) throw new Error('Malformed frame');
        const item = askEvent.parse({ event: frame[1], data: JSON.parse(frame[2]!) });
        if (item.event === 'sources' ? started : !started && item.event !== 'error') throw new Error('Unexpected event');
        started = true;
        yield item;
        if (item.event === 'done' || item.event === 'error') return;
      }
      if (pending.length > 8192) throw new Error('Oversized frame');
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
