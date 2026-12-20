import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

// Local, disposable demo only. Success creates two accounts and two returned loans.
const base = 'http://127.0.0.1:3000/v1';
const copyId = 'c01';

async function request(method, path, body, token, key) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  if (key) headers['Idempotency-Key'] = key;
  const response = await fetch(base + path, {
    method, headers, body: JSON.stringify(body), signal: AbortSignal.timeout(10000), redirect: 'error',
  });
  const raw = await response.text();
  let data = {};
  if (raw) {
    try { data = JSON.parse(raw); }
    catch { throw new Error(method + ' ' + path + ' did not return JSON.'); }
  }
  return { status: response.status, data };
}
async function newMember() {
  const account = { email: 'race-' + randomUUID() + '@example.com', password: 'A9!' + randomUUID() + 'z' };
  const created = await request('POST', '/auth/register', account);
  assert.equal(created.status, 201, 'Registration failed, status ' + created.status);
  const login = await request('POST', '/auth/login', account);
  assert.equal(login.status, 200, 'Login failed, status ' + login.status);
  assert.ok(typeof login.data.accessToken === 'string' && login.data.accessToken.length > 0, 'Expected an access token');
  return { token: login.data.accessToken, key: randomUUID() };
}
const borrow = (member, key = member.key) => request('POST', '/loans', { copyId }, member.token, key);
const giveBack = (member, id) => request('POST', '/loans/' + encodeURIComponent(id) + '/return', {}, member.token, randomUUID());
async function activeCount(members) {
  const lists = await Promise.all(members.map(m => request('GET', '/loans?active=true', undefined, m.token)));
  return lists.reduce((count, r) => {
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.data.items));
    return count + r.data.items.filter(item => item.copyId === copyId).length;
  }, 0);
}
try {
  const members = await Promise.all([newMember(), newMember()]);
  const attempts = await Promise.all(members.map(m => borrow(m)));
  assert.deepEqual(attempts.map(r => r.status).sort(), [201, 409], 'Expected exactly one 201 and one 409 for c01.');
  const winner = attempts.findIndex(r => r.status === 201);
  const loser = 1 - winner;
  const loan = attempts[winner].data;
  assert.ok(loan.id && loan.copyId === copyId && Number.isFinite(Date.parse(loan.dueAt)), 'Invalid loan fields');
  assert.equal(attempts[loser].data.error?.code, 'COPY_UNAVAILABLE');
  assert.equal(await activeCount(members), 1);
  console.log('PASS  Same copy, two members | one 201, one 409, one visible active loan');
  const replay = await borrow(members[winner]);
  assert.equal(replay.status, 201);
  assert.equal(replay.data.id, loan.id, 'Retry changed loan ID');
  assert.equal((await giveBack(members[loser], loan.id)).status, 403);
  assert.equal(await activeCount(members), 1);
  console.log('PASS  Retry replayed the original loan | non-owner return refused');
  const returned = await giveBack(members[winner], loan.id);
  assert.equal(returned.status, 200);
  assert.equal(returned.data.id, loan.id);
  assert.ok(Number.isFinite(Date.parse(returned.data.returnedAt)));
  assert.equal(await activeCount(members), 0);
  const second = await borrow(members[loser], randomUUID());
  assert.equal(second.status, 201);
  assert.ok(second.data.id && second.data.id !== loan.id && second.data.copyId === copyId);
  assert.equal((await giveBack(members[loser], second.data.id)).status, 200);
  assert.equal(await activeCount(members), 0);
  console.log('PASS  Owner returned c01 | second member borrowed and returned it | zero active loans');
} catch (error) {
  console.error('Checkout check failed. Verify the local phase 03 gateway, demo data and availability of c01.');
  console.error(error.message, error.cause?.code ?? '');
  process.exitCode = 1;
}
