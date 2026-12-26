import { setTimeout as sleep } from 'node:timers/promises';
import type { Pool } from 'pg';
import { fineExchange, loanEvent, loanExchange } from '@library/contracts';
import { consumerFailure, consumeQueue, log, openRabbit, publishEvent, relayPending, supervise, waitForClose,
  type Rabbit } from '@library/runtime';
import { FineRepository } from './repository';

export async function consumeReturns(broker: Rabbit, pool: Pool) {
  const fines = new FineRepository(pool);
  await consumeQueue(broker, async message => {
    let event;
    try {
      event = loanEvent.parse(JSON.parse(message.content.toString()));
      if (event.aggregateId !== message.fields.routingKey) throw new Error('Wrong routing key');
    } catch {
      // Notification independently quarantines invalid deliveries on this exchange.
      consumerFailure('fine', 'invalid');
      log('fine', 'loan.invalid');
      return;
    }
    if (event.type !== 'LoanReturned.v1') return;
    const assessment = await fines.assess(event);
    if (assessment) log('fine', 'fine.assessed', {
      eventId: assessment.eventId, correlationId: assessment.correlationId,
    });
  });
}

export function runWorkers(pool: Pool, stop: AbortSignal) {
  const consumer = supervise('fine', async signal => {
    const broker = await openRabbit(loanExchange, 'fine');
    try {
      await consumeReturns(broker, pool);
      await waitForClose(broker, signal);
    } finally {
      await broker.close();
    }
  }, stop);
  const relay = supervise('fine', async signal => {
    const broker = await openRabbit(fineExchange);
    try {
      while (!signal.aborted && !broker.signal.aborted) {
        const sent = await relayPending(pool, 'fine', event => publishEvent(broker, event));
        if (!sent) await sleep(300);
      }
    } finally {
      await broker.close();
    }
  }, stop);
  return Promise.all([consumer, relay]);
}
