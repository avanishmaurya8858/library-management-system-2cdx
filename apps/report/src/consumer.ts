import type { Pool } from 'pg';
import { fineEvent, fineExchange, loanEvent, loanExchange } from '@library/contracts';
import { consumeQueue, consumerFailure, log, openRabbit, supervise, waitForClose, type Rabbit } from '@library/runtime';
import { ReportRepository } from './repository';

export async function consumeReport(broker: Rabbit, pool: Pool, domain: 'loans' | 'fines') {
  const repository = new ReportRepository(pool);
  const schema = domain === 'loans' ? loanEvent : fineEvent;
  await consumeQueue(broker, async message => {
    let event;
    try {
      event = schema.parse(JSON.parse(message.content.toString()));
      if (message.fields.routingKey !== event.aggregateId) throw new Error('Wrong routing key');
    } catch {
      consumerFailure('report', 'invalid');
      log('report', 'event.invalid', { domain });
      return;
    }
    const applied = await repository.record(event);
    log('report', applied ? 'daily.updated' : 'daily.duplicate', {
      eventId: event.eventId, correlationId: event.correlationId, type: event.type,
    });
  });
}

export function runWorkers(pool: Pool, stop: AbortSignal) {
  function listen(domain: 'loans' | 'fines', exchange: string) {
    return supervise('report', async signal => {
      const broker = await openRabbit(exchange, 'report');
      try {
        await consumeReport(broker, pool, domain);
        await waitForClose(broker, signal);
      } finally {
        await broker.close();
      }
    }, stop);
  }
  return Promise.all([listen('loans', loanExchange), listen('fines', fineExchange)]);
}
