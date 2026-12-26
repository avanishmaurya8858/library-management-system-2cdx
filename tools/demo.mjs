// Disposable local rehearsal. Only the synthetic loan created here is backdated
// and replayed. Both service interruptions have bounded waits and recovery.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseEnv } from 'node:util';

const env = { ...parseEnv(readFileSync('.env', 'utf8')), ...process.env };
const trace = randomUUID();
const questions = JSON.parse(readFileSync('fixtures/questions.json', 'utf8'));
function compose(args, input) {
  return execFileSync('docker', ['compose', '-f', 'compose.yaml', '-f', 'compose.stack.yaml', '--profile', 'full', ...args],
    { input, encoding: 'utf8', timeout: 150000, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}
const sql = (loan, statement) => compose(['exec', '-T', 'postgres', 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1',
  '-v', 'loan=' + loan, '-U', 'borrowing', '-d', 'library_dev', '-f', '-'], statement);
async function outage(service, exercise) {
  console.log('Stopping', service);
  try {
    compose(['stop', '--timeout', '15', service]);
    await exercise();
  } finally {
    compose(['up', '-d', '--no-build', '--no-deps', '--wait', '--wait-timeout', '110', service]);
    console.log('Recovered', service);
  }
}
async function until(note, check) {
  for (let attempt = 0; attempt < 45; attempt++) {
    if (await check()) return;
    await sleep(1000);
  }
  throw new Error('Timeout waiting for ' + note);
}

async function call(path, body, token, status = 200, key = randomUUID()) {
  const headers = { connection: 'close', 'content-type': 'application/json', 'x-request-id': trace, 'idempotency-key': key };
  if (token) headers.authorization = 'Bearer ' + token;
  const response = await fetch('http://127.0.0.1:3000' + path, {
    method: body ? 'POST' : 'GET', headers, body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000), redirect: 'error',
  });
  assert.equal(response.status, status, path + ' returned ' + response.status + ', expected ' + status);
  if (path === '/v1/ask' && status === 200) {
    const events = (await response.text()).trim().split('\n\n').map(frame => JSON.parse(frame.split('data: ')[1]));
    return { provider: events[0].provider, ...events.at(-1) };
  }
  return response.json();
}

async function grafana(path) {
  const address = compose(['port', 'grafana', '3000']);
  assert.match(address, /^127\.0\.0\.1:\d+$/);
  const response = await fetch('http://' + address + '/api/' + path, {
    headers: { connection: 'close', authorization: 'Basic ' + Buffer.from('admin:' + env.GRAFANA_ADMIN_PASSWORD).toString('base64') },
    signal: AbortSignal.timeout(5000), redirect: 'error',
  });
  assert.equal(response.status, 200);
  return response.json();
}
async function demo() {
  assert.match(process.env.COMPOSE_PROJECT_NAME ?? '', /^library-(demo|p10|ci)-[a-z0-9-]+$/);
  assert.equal(compose(['port', 'gateway', '3000']), '127.0.0.1:3000');
  const account = { email: 'demo-' + trace + '@example.com', password: randomUUID() };
  await call('/v1/auth/register', account, undefined, 201);
  const token = (await call('/v1/auth/login', account)).accessToken;
  const checkout = (copyId, status, key) => call('/v1/loans', { copyId }, token, status, key);
  const inbox = async () => (await call('/v1/notifications', undefined, token)).items;
  const admin = (await call('/v1/auth/login', { email: env.LIBRARIAN_EMAIL, password: env.LIBRARIAN_PASSWORD })).accessToken;
  const demoCopy = 'c' + Date.now();
  await call('/v1/copies', { id: demoCopy, bookId: 'b02' }, admin, 201);
  const key = randomUUID();
  let loan;
  await outage('rabbitmq', async () => {
    loan = (await checkout(demoCopy, 201, key)).id;
    assert.equal((await checkout(demoCopy, 201, key)).id, loan);
    assert.equal(sql(loan, "SELECT count(*) FROM borrowing.outbox WHERE loan_id=:'loan' AND sent_at IS NULL"), '1');
    console.log('PASS checkout and retry, one pending event', { trace, loan });
  });
  await until('loan notification', async () => (await inbox()).some(item => item.loanId === loan));
  const event = (await inbox()).find(item => item.loanId === loan).eventId;
  await until('publish confirmation', () =>
    sql(loan, "SELECT count(*) FROM borrowing.outbox WHERE loan_id=:'loan' AND sent_at IS NOT NULL") === '1');
  assert.equal(sql(loan, "UPDATE borrowing.outbox SET sent_at=NULL WHERE loan_id=:'loan' AND version=1 RETURNING event_id"), event);
  await until('duplicate suppression', () => compose(['logs', '--tail', '200', 'notification-worker'])
    .split('\n').some(line => line.includes(event) && line.includes('inbox.duplicate')));
  assert.equal((await inbox()).filter(item => item.eventId === event).length, 1);
  console.log('PASS duplicate delivery, one inbox entry', event);

  assert.equal(sql(loan, "UPDATE borrowing.loans SET borrowed_at=now()-interval '15 days', due_at=now()-interval '1 second' WHERE id=:'loan' AND returned_at IS NULL RETURNING id"), loan);
  const dashboard = await grafana('dashboards/uid/library-operations');
  assert.equal(dashboard.dashboard.uid, 'library-operations');
  await outage('fine', async () => {
    assert.equal((await checkout(demoCopy, 201, key)).id, loan);
    await call('/v1/loans/' + loan + '/return', {}, token);
    for (let i = 0; i < 4; i++) assert.equal((await checkout('c03', 503)).error.code, 'FINE_UNAVAILABLE');
    await until('Grafana circuit sample', async () => {
      const q = await grafana('datasources/proxy/uid/library-prometheus/api/v1/query?query=library_fine_breaker_state');
      const sample = q.data.result[0]?.value[1];
      if (Number(sample) > 0) console.log('PASS return, replay, four refusals, Grafana breaker state', sample);
      return Number(sample) > 0;
    });
  });

  await until('fine and notification', async () => {
    const fines = await call('/v1/fines', undefined, token);
    return fines.balancePaise === 500 && fines.items.length === 1 && fines.items[0].loanId === loan &&
      (await inbox()).filter(item => item.loanId === loan && item.amountPaise === 500).length === 1;
  });
  const day = sql(loan, "SELECT (returned_at AT TIME ZONE 'UTC')::date FROM borrowing.loans WHERE id=:'loan'");
  await until('daily report', async () => {
    const report = await call('/v1/reports/daily?from=' + day, undefined, admin);
    return report.items[0].assessedPaise >= 500;
  });
  console.log('PASS one 500-paise debit and fine notice, librarian report available');

  const graph = await call('/graphql', { query: '{ recommendations(bookId:"b01"){mode model items{id}} }' });
  const rec = graph.data.recommendations;
  assert.ok(rec.items.length && rec.items.every(item => item.id !== 'b01'));
  console.log('Recommendations', rec.model, rec.items.map(item => item.id));
  const ask = (i, status) => call('/v1/ask', { question: questions[i].question }, token, status);
  const browser = await ask(2);
  assert.deepEqual(browser.citations, ['b03']);
  assert.equal((await ask(6)).abstained, true);
  for (let i = 2; i < 30; i++) assert.equal((await ask(6)).abstained, true);
  assert.equal((await ask(6, 429)).error.code, 'ASK_BUDGET_EXCEEDED');
  console.log('PASS', browser.provider, 'b03, violin abstention and request 31 refused with 429');
}
demo().catch(error => {
  console.error('Demo failed', error.name, error.cause?.code ?? '', error.message.split('\n')[0]);
  process.exitCode = 1;
});
