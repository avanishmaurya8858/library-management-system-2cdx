import { connect, type ConfirmChannel, type ConsumeMessage } from 'amqplib';
import { loanExchange, type LoanEvent } from '@library/contracts';
import { localPort, setting } from './config';
import { log } from './http';

export type Delivery = ConsumeMessage;
export type Rabbit = Awaited<ReturnType<typeof openRabbit>>;

export async function openRabbit(exchange: string = loanExchange) {
  const connection = await connect({
    hostname: '127.0.0.1', port: localPort('RABBITMQ_PORT', 5672), heartbeat: 5,
    username: 'library', password: setting('RABBITMQ_PASSWORD'),
  }, { timeout: 5000 });
  const queue = 'notification.' + exchange;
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
    // Bind before the first publish, even when Notification is offline.
    await channel.assertQueue(queue, { durable: true, arguments: { 'x-single-active-consumer': true } });
    await channel.bindQueue(queue, exchange, '#');
    return { channel, exchange, queue, close, signal: closed.signal };
  } catch (error) {
    await close();
    throw error;
  }
}

// The relay publishes one message at a time. RabbitMQ returns unroutable messages
// before confirming them, so a positive confirm alone is insufficient.
export async function publishLoan(broker: Rabbit, event: LoanEvent) {
  const { channel, exchange } = broker;
  let returned = false;
  const unrouted = () => { returned = true; };
  channel.on('return', unrouted);
  const timer = setTimeout(() => void broker.close(), 10000);
  try {
    await confirm(channel, exchange, event);
    if (returned) throw new Error('Loan event has no route');
  } finally {
    clearTimeout(timer);
    channel.off('return', unrouted);
  }
}

function confirm(channel: ConfirmChannel, exchange: string, event: LoanEvent) {
  return new Promise<void>((resolve, reject) => {
    channel.publish(exchange, event.aggregateId, Buffer.from(JSON.stringify(event)), {
      persistent: true, mandatory: true, contentType: 'application/json',
      messageId: event.eventId, correlationId: event.correlationId, type: event.type,
    }, error => error ? reject(error) : resolve());
  });
}
