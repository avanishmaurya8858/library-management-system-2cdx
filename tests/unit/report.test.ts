import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { finish, httpApp } from '@library/runtime';
import { reportRange } from '../../apps/report/src/app';
import { EligibilityBreaker } from '../../apps/borrowing/src/eligibility';

it('uses inclusive UTC dates and supports a single day or the full 31 day budget', () => {
  expect(reportRange.parse({ from: '2024-02-29' })).toEqual({ from: '2024-02-29', to: '2024-02-29' });
  const month = { from: '2025-12-20', to: '2026-01-19' };
  expect(reportRange.parse(month)).toEqual(month);
});

it.each([
  { from: '2025-02-29' }, { from: '0000-01-01' }, { to: '2024-01-01T10:00:00Z' },
  { from: '2025-02-01', to: '2025-01-31' }, { from: '2026-01-01', to: '2026-02-01' },
  { from: ['2025-01-01', '2025-02-01'] }, { memberId: 'any' },
])('rejects invalid or unbounded report input %j', input => {
  expect(reportRange.safeParse(input).success).toBe(false);
});

it('exports latency and errors using route templates without request, user or path values', async () => {
  const app = httpApp('gateway', async () => {});
  app.get('/v1/loans/:id', (_req, res) => res.sendStatus(503));
  const api = request(finish(app, 'gateway'));
  const privateValue = randomUUID();
  await api.get('/v1/loans/' + privateValue + '?q=' + privateValue).set('X-Request-Id', privateValue).expect(503);
  await api.get('/unknown/' + privateValue).expect(404);
  const { text } = await api.get('/metrics').expect(200);
  expect(text).toMatch(/library_http_request_duration_seconds_count\{.*route="\/v1\/loans\/:id".*\} 1/);
  expect(text).toMatch(/library_http_requests_total\{.*status="5xx".*\} 1/);
  expect(text).toContain('route="unmatched"');
  expect(text).not.toContain(privateValue);
});

it('scrapes the breaker without triggering a probe or changing its state', async () => {
  let now = 0;
  const lookup = jest.fn().mockRejectedValue(new Error('offline'));
  const breaker = new EligibilityBreaker(lookup, () => now);
  const app = httpApp('borrowing', async () => {}, { breaker: () => breaker.state() });
  async function readState(expected: number) {
    const { text } = await request(app).get('/metrics').expect(200);
    expect(text).toContain('library_fine_breaker_state{service="borrowing"} ' + expected);
  }
  await readState(0);
  for (let i = 0; i < 3; i++) await breaker.check('member', 'trace');
  await readState(1);
  now = 5000;
  await readState(2);
  expect(lookup).toHaveBeenCalledTimes(3);
  lookup.mockResolvedValue('allow');
  await breaker.check('member', 'trace');
  await readState(0);
});
