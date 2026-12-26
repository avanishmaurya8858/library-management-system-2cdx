import { Counter, Gauge, Histogram, Registry } from '@prometheus-io/client';
import type { Pool, PoolClient } from 'pg';
import type { Service } from '@library/contracts';

export type Subscriber = 'notification' | 'fine' | 'search' | 'report';
export type Sensors = { outbox?: Pool | PoolClient; breaker?: () => number };

// Workers start independently from their HTTP servers. Keep the counters by
// owner, with fixed labels even for malformed messages and test queues.
const failures = new Map<Subscriber, Counter<'reason'>>();
function failureCounter(owner: Subscriber) {
  let counter = failures.get(owner);
  if (!counter) {
    counter = new Counter({
      name: 'library_consumer_failures_total', help: 'Invalid deliveries and failed processing attempts.',
      labelNames: ['reason'], registers: [],
    });
    counter.inc({ reason: 'processing' }, 0);
    counter.inc({ reason: 'invalid' }, 0);
    failures.set(owner, counter);
  }
  return counter;
}

export function consumerFailure(owner: Subscriber, reason: 'invalid' | 'processing') {
  failureCounter(owner).inc({ reason });
}

export function metrics(service: Service, sensors: Sensors = {}) {
  const registry = new Registry();
  registry.setDefaultLabels({ service });
  const registers = [registry];
  const duration = new Histogram({
    name: 'library_http_request_duration_seconds', help: 'Completed HTTP request duration.',
    labelNames: ['method', 'route'], buckets: [0.005, 0.025, 0.1, 0.25, 0.5, 1, 2.5, 5], registers,
  });
  const requests = new Counter({
    name: 'library_http_requests_total', help: 'HTTP responses by status class.',
    labelNames: ['method', 'route', 'status'], registers,
  });

  if (service === 'fine' || service === 'search' || service === 'report' || service === 'notification') {
    registry.registerMetric(failureCounter(service));
  }
  const { breaker, outbox } = sensors;
  if (breaker) new Gauge({
    name: 'library_fine_breaker_state', help: 'Fine eligibility circuit. 0 closed, 1 open, 2 half-open.',
    registers, collect() { this.set(breaker()); },
  });
  if (outbox && (service === 'borrowing' || service === 'fine' || service === 'catalog')) new Gauge({
    name: 'library_outbox_oldest_pending_seconds', help: 'Age of oldest unsent event, zero when drained.',
    registers, async collect() {
      try {
        const result = await outbox.query(
          `SELECT greatest(0,extract(epoch FROM now() - min((event->>'occurredAt')::timestamptz))) AS age
           FROM ${service}.outbox WHERE sent_at IS NULL`,
        );
        this.set(Number(result.rows[0].age));
      } catch {
        // An unreachable database must not look like a drained queue.
        this.set(Number.NaN);
      }
    },
  });

  return {
    registry,
    observe(method: string, route: string, code: number, seconds: number) {
      const labels = { method, route };
      duration.observe(labels, seconds);
      requests.inc({ ...labels, status: Math.floor(code / 100) + 'xx' });
    },
  };
}
