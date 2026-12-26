import { networkHost } from '@library/contracts';
import { connect, type ConfirmChannel, type ConsumeMessage } from 'amqplib';
import { fineExchange, loanExchange, type LoanEvent, type FineEvent, type BookEvent } from '@library/contracts';
import { localPort, setting } from './config';
import { log } from './http';
import { consumerFailure, type Subscriber } from './metrics';

export type Delivery = ConsumeMessage;
export type Rabbit = Awaited<ReturnType<typeof openRabbit>>;

export async function openRabbit(exchange: string = loanExchange, subscriber: Subscriber = 'notification') {
  const connection = await connect({
    hostname: networkHost('rabbitmq'), port: localPort('RABBITMQ_PORT', 5672), heartbeat: 5,
    username: 'library', password: setting('RABBITMQ_PASSWORD'),
  }, { timeout: 5000 });
  const queue = subscriber + '.' + exchange;
  const closed = new AbortController();
  const close = async () => {
    closed.abort();
    await connection.close().catch(() => {});
  };
  const failed = () => {
    log('rabbitmq', 'connection.failed');
    closed.abort();
  };
  connection.on('error', failed);
  connection.once('close', () => closed.abort());
  try {
    const channel = await connection.createConfirmChannel();
    channel.on('error', failed);
    channel.once('close', () => closed.abort());
    await channel.assertExchange(exchange, 'topic', { durable: true });
    // Publishers declare all durable subscriptions before sending, even if a consumer is down.
    const queues = exchange === loanExchange
      ? ['notification.' + exchange, 'fine.' + exchange, 'report.' + exchange]
      : exchange === fineExchange ? ['notification.' + exchange, 'report.' + exchange] : [queue];
    for (const name of queues) {
      await channel.assertQueue(name, { durable: true, arguments: { 'x-single-active-consumer': true } });
      await channel.bindQueue(name, exchange, '#');
    }
    return { channel, exchange, queue, subscriber, close, signal: closed.signal };
  } catch (error) {
    await close();
    throw error;
  }
}

// The relay publishes one message at a time. RabbitMQ returns unroutable messages
// before confirming them, so a positive confirm alone is insufficient.
export function publishLoan(broker: Rabbit, event: LoanEvent) {
  return publishEvent(broker, event);
}

export async function publishEvent(broker: Rabbit, event: LoanEvent | FineEvent | BookEvent) {
  const { channel, exchange } = broker;
  let returned = false;
  const unrouted = () => { returned = true; };
  channel.on('return', unrouted);
  const timer = setTimeout(() => void broker.close(), 10000);
  try {
    await confirm(channel, exchange, event);
    if (returned) throw new Error('Event has no route');
  } finally {
    clearTimeout(timer);
    channel.off('return', unrouted);
  }
}

function confirm(channel: ConfirmChannel, exchange: string, event: LoanEvent | FineEvent | BookEvent) {
  return new Promise<void>((resolve, reject) => {
    channel.publish(exchange, event.aggregateId, Buffer.from(JSON.stringify(event)), {
      persistent: true, mandatory: true, contentType: 'application/json',
      messageId: event.eventId, correlationId: event.correlationId, type: event.type,
    }, error => error ? reject(error) : resolve());
  });
}

export async function consumeQueue(broker: Rabbit, process: (message: Delivery) => Promise<void>) {
  const { channel, queue } = broker;
  await channel.prefetch(1);
  await channel.consume(queue, async message => {
    if (!message) return broker.close();
    try {
      await process(message);
      channel.ack(message);
    } catch {
      consumerFailure(broker.subscriber, 'processing');
      // Closing requeues unacknowledged work. The supervisor delays reconnection.
      await broker.close();
    }
  }, { noAck: false });
}

export async function waitForClose(broker: Rabbit, signal: AbortSignal) {
  const stop = AbortSignal.any([signal, broker.signal]);
  if (!stop.aborted) await new Promise<void>(resolve => {
    stop.addEventListener('abort', () => resolve(), { once: true });
  });
}
