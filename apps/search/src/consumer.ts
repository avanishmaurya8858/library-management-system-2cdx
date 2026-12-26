import { bookEvent } from '@library/contracts';
import { consumerFailure, consumeQueue, log, type Rabbit } from '@library/runtime';
import type { BookIndex } from './index-store';

export async function consumeBooks(broker: Rabbit, index: BookIndex) {
  await consumeQueue(broker, async message => {
    let event;
    try {
      event = bookEvent.parse(JSON.parse(message.content.toString()));
      if (message.fields.routingKey !== event.aggregateId) throw new Error('Wrong routing key');
    } catch {
      consumerFailure('search', 'invalid');
      log('search', 'book.invalid');
      return;
    }
    const applied = await index.upsert(event.data);
    log('search', applied ? 'book.indexed' : 'book.stale', {
      eventId: event.eventId, correlationId: event.correlationId, revision: event.version,
    });
  });
}
