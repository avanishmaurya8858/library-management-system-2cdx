import { setTimeout as sleep } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { inboxEvent, loanExchange, fineExchange, type LoanEvent, type FineEvent } from '@library/contracts';
import { log, consumerFailure, consumeQueue, type Rabbit, type Delivery } from '@library/runtime';

export function decode(key: Buffer | null, value: Buffer | null) {
  try {
    const event = inboxEvent.parse(JSON.parse(value?.toString() ?? ''));
    if (key?.toString() === event.aggregateId) return event;
  } catch {
    // Never log untrusted message contents.
  }
}

export async function storeItem(pool: Pool, event: LoanEvent | FineEvent) {
  const fine = event.type === 'FineAssessed.v1' ? event.data : undefined;
  const result = await pool.query(
    `INSERT INTO notification.inbox(event_id,recipient,correlation_id,kind,loan_id,copy_id,occurred_at,fine_id,amount_paise)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(recipient,event_id) DO NOTHING`,
    [event.eventId, event.data.memberId, event.correlationId, event.type, event.data.loanId,
      event.data.copyId, event.occurredAt, fine?.fineId, fine?.amountPaise],
  );
  log('notification', result.rowCount ? 'inbox.created' : 'inbox.duplicate',
    { eventId: event.eventId, correlationId: event.correlationId });
}

export async function processRecord(pool: Pool, source: string, message: Delivery) {
  const key = Buffer.from(message.fields.routingKey);
  const event = decode(key, message.content);
  const sourceExchange = message.fields.exchange;
  const wrongExchange = event?.type === 'FineAssessed.v1'
    ? sourceExchange === loanExchange : sourceExchange === fineExchange;
  if (event && !wrongExchange) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await storeItem(pool, event);
        return;
      } catch {
        if (attempt < 2) await sleep(100 * 2 ** attempt);
      }
    }
  }
  // Delivery tags change after reconnect. Deduplicate poison messages by content.
  const deliveryKey = createHash('sha256').update(key).update('\0').update(message.content).digest('hex');
  await pool.query(
    `INSERT INTO notification.dead_letters(source,delivery_key,message_key,payload,reason)
     VALUES ($1,$2,$3,$4,$5) ON CONFLICT(source,delivery_key) DO NOTHING`,
    [source, deliveryKey, key, message.content, event && !wrongExchange ? 'RETRIES_EXHAUSTED' : 'INVALID_EVENT'],
  );
  consumerFailure('notification', event && !wrongExchange ? 'processing' : 'invalid');
  log('notification', 'inbox.quarantined', { source, deliveryKey });
}

export async function consume(broker: Rabbit, pool: Pool) {
  await consumeQueue(broker, message => processRecord(pool, broker.queue, message));
}
