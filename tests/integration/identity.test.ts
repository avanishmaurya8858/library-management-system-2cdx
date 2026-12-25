import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { Server } from 'node:http';
import type { Express } from 'express';
import jwt from 'jsonwebtoken';
import { databasePool, transaction } from '@library/runtime';
import { createAuth } from '../../apps/auth/src/app';
import { hashPassword } from '../../apps/auth/src/credentials';
import { migrate as migrateAuth } from '../../apps/auth/src/migrate';
import { connectRedis } from '../../apps/auth/src/redis';
import { accessTokens, digest } from '../../apps/auth/src/tokens';
import { createUser } from '../../apps/user/src/app';
import { migrate as migrateUser } from '../../apps/user/src/migrate';
import { createApp } from '../../apps/catalog/src/app';
import { migrate as migrateCatalog } from '../../apps/catalog/src/database/migrate';
import { createBorrowing } from '../../apps/borrowing/src/app';
import { migrate as migrateBorrowing } from '../../apps/borrowing/src/migrate';
import { createNotification } from '../../apps/notification/src/app';
import { migrate as migrateNotification } from '../../apps/notification/src/migrate';
import { storeItem } from '../../apps/notification/src/consumer';
import { createGateway } from '../../apps/gateway/src/app';

const notification = databasePool('notification', 'library_test');
let notificationUrl: string;
const borrowing = databasePool('borrowing', 'library_test');
let borrowingUrl: string;
const auth = databasePool('auth', 'library_test');
const user = databasePool('profile', 'library_test');
const catalog = databasePool('catalog', 'library_test');
const redis = connectRedis(true);
const secret = randomBytes(32).toString('hex');
const tokens = accessTokens(secret);
const servers: Server[] = [];
const run = randomUUID();
const password = randomUUID();
const emails = ['alice', 'bob', 'staff', 'extra'].map(name => name + run + '@example.test');
const book = { id: 'b' + randomInt(100000000, 999999999), title: 'Sample', author: 'Author', summary: 'Short' };
const denyKeys: string[] = [];
let createdBook = false;
let gateway: string;
let authUrl: string;
let userUrl: string;
let catalogUrl: string;

async function listen(app: Express) {
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  await once(server, 'listening', { signal: AbortSignal.timeout(4000) });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected loopback server');
  return 'http://127.0.0.1:' + address.port;
}

async function call(method: string, path: string, token?: string, body?: object, base = gateway, key?: string) {
  const headers: Record<string, string> = {
    'content-type': 'application/json', 'x-request-id': run, 'x-user-id': 'other', 'x-role': 'librarian',
  };
  if (key) headers['idempotency-key'] = key;
  if (token) headers.authorization = 'Bearer ' + token;
  const response = await fetch(base + '/v1/' + path, {
    method, headers, body: JSON.stringify(body), signal: AbortSignal.timeout(8000), redirect: 'error',
  });
  expect(response.headers.get('x-request-id')).toBe(run);
  const data = response.status === 204 ? {} : await response.json();
  return { status: response.status, data };
}

const register = (index: number) => call('POST', 'auth/register', undefined, { email: emails[index], password });
const refresh = (refreshToken: string) => call('POST', 'auth/refresh', undefined, { refreshToken });
async function login(index = 0) {
  const result = await call('POST', 'auth/login', undefined, { email: emails[index], password });
  expect(result.status).toBe(200);
  return result.data as { accessToken: string; refreshToken: string };
}

beforeAll(async () => {
  if (redis.status !== 'ready') await once(redis, 'ready', { signal: AbortSignal.timeout(4000) });
  await transaction(auth, migrateAuth);
  await transaction(user, migrateUser);
  await transaction(catalog, migrateCatalog);
  authUrl = await listen(createAuth(auth, redis, secret));
  userUrl = await listen(createUser(user, authUrl));
  catalogUrl = await listen(createApp(catalog, authUrl));
  await transaction(borrowing, migrateBorrowing);
  borrowingUrl = await listen(createBorrowing(borrowing, authUrl, catalogUrl));
  await transaction(notification, migrateNotification);
  notificationUrl = await listen(createNotification(notification, authUrl));
  gateway = await listen(createGateway({ auth: authUrl, user: userUrl, catalog: catalogUrl, borrowing: borrowingUrl, notification: notificationUrl }));
  expect((await register(0)).status).toBe(201);
  expect((await register(1)).status).toBe(201);
  await auth.query("INSERT INTO auth.accounts(email,password_hash,role) VALUES ($1,$2,'librarian')",
    [emails[2], await hashPassword(password)]);
});

afterAll(async () => {
  await Promise.all(servers.map(server => new Promise<void>(resolve => server.close(() => resolve()))));
  try {
    if (createdBook) await catalog.query('DELETE FROM catalog.books WHERE id=$1', [book.id]);
    const ids = await auth.query('DELETE FROM auth.accounts WHERE email = ANY($1) RETURNING id', [emails]);
    await user.query('DELETE FROM profile.members WHERE subject = ANY($1::uuid[])', [ids.rows.map(r => r.id)]);
    for (const key of denyKeys) await redis.del(key);
  } finally {
    redis.disconnect();
    await Promise.all([auth.end(), user.end(), catalog.end(), borrowing.end(), notification.end()]);
  }
});

it('rejects role escalation, duplicate emails and invalid credentials', async () => {
  const signup = { email: emails[3], password, role: 'librarian' };
  expect((await call('POST', 'auth/register', undefined, signup)).status).toBe(400);
  expect((await register(0)).status).toBe(409);
  const denied = await call('POST', 'auth/login', undefined, { email: emails[0], password: randomUUID() });
  expect(denied.status).toBe(401);
  expect((await call('GET', 'me')).status).toBe(401);
  expect((await call('GET', 'me', undefined, undefined, userUrl)).status).toBe(401);
  const internal = await fetch(gateway + '/internal/session', { signal: AbortSignal.timeout(4000) });
  expect(internal.status).toBe(404);
  await internal.body?.cancel();
});

it('uses verified subjects for first PUT, replacement, and reads across two members', async () => {
  const a = (await login()).accessToken;
  const b = (await login(1)).accessToken;
  expect((await call('GET', 'me', b)).status).toBe(404);
  const first = await call('PUT', 'me', a, { displayName: 'Alice' });
  expect(first.status).toBe(200);
  expect((await call('PUT', 'me', b, { id: first.data.id, displayName: 'Bob' })).status).toBe(400);
  expect((await call('PUT', 'me', b, { displayName: 'Bob' })).status).toBe(200);
  expect((await call('PUT', 'me', a, { displayName: 'Updated' })).status).toBe(200);
  expect((await call('GET', 'me?id=' + first.data.id, b)).data.displayName).toBe('Bob');
  expect((await call('GET', 'me', a)).data).toEqual({ id: first.data.id, displayName: 'Updated' });
});

it('checks librarian writes at Gateway and Catalog while allowing public reads', async () => {
  const member = (await login()).accessToken;
  const staff = (await login(2)).accessToken;
  for (const base of [gateway, catalogUrl]) {
    expect((await call('POST', 'books', member, book, base)).status).toBe(403);
    expect((await call('PUT', 'books/b01', member, book, base)).status).toBe(403);
  }
  const created = await call('POST', 'books', staff, book);
  createdBook = created.status === 201;
  expect(created.status).toBe(201);
  expect((await call('POST', 'books', staff, book)).status).toBe(409);
  const path = 'books/' + book.id;
  const update = { title: 'Revised', author: book.author, summary: book.summary };
  expect((await call('PUT', path, staff, update)).status).toBe(200);
  expect((await call('GET', path)).data).toEqual({ id: book.id, ...update });
  expect((await call('GET', 'books?limit=-1')).status).toBe(400);
  const row = await catalog.query('SELECT revision FROM catalog.books WHERE id=$1', [book.id]);
  expect(row.rows[0].revision).toBe(2);
});

it('verifies expiry against an otherwise active session', async () => {
  const pair = await login();
  const { sub, role, sid } = tokens.verify('Bearer ' + pair.accessToken)!;
  const expired = jwt.sign({ sub, role, sid }, secret, {
    issuer: 'library-auth', audience: 'library-api', expiresIn: -10, jwtid: randomUUID(),
  });
  expect((await call('GET', 'me', expired)).status).toBe(401);
  expect((await call('GET', 'me', pair.accessToken + 'bad')).status).toBe(401);
});

it('stores hashes and commits family revocation after reuse without affecting another login', async () => {
  const original = await login();
  const independent = await login();
  const db = await auth.query(
    'SELECT password_hash FROM auth.accounts a JOIN auth.sessions s ON a.id=s.account_id JOIN auth.refresh_tokens t ON s.id=t.session_id WHERE digest=$1',
    [digest(original.refreshToken)],
  );
  expect(db.rows[0].password_hash.startsWith('$argon2id$')).toBe(true);
  const rotated = await refresh(original.refreshToken);
  expect(rotated.status).toBe(200);
  expect(rotated.data.refreshToken !== original.refreshToken).toBe(true);
  expect((await refresh(original.refreshToken)).status).toBe(401);
  expect((await refresh(rotated.data.refreshToken)).status).toBe(401);
  expect((await call('GET', 'me', rotated.data.accessToken)).status).toBe(401);
  expect((await refresh(independent.refreshToken)).status).toBe(200);
});

it('allows exactly one concurrent rotation, then invalidates even the winner', async () => {
  const pair = await login();
  const results = await Promise.all([refresh(pair.refreshToken), refresh(pair.refreshToken)]);
  expect(results.map(r => r.status).sort()).toEqual([200, 401]);
  const winner = results.find(r => r.status === 200)!;
  expect((await refresh(winner.data.refreshToken)).status).toBe(401);
  expect((await call('GET', 'me', winner.data.accessToken)).status).toBe(401);
});

it('rejects a denylisted JWT even when its PostgreSQL session is still active', async () => {
  const pair = await login();
  const claims = tokens.verify('Bearer ' + pair.accessToken)!;
  denyKeys.push(claims.jti);
  await redis.set(claims.jti, '1', 'EXAT', claims.exp);
  expect((await call('GET', 'me', pair.accessToken)).status).toBe(401);
  expect((await refresh(pair.refreshToken)).status).toBe(200);
});

it('rejects refresh after the absolute family deadline', async () => {
  const pair = await login();
  const claims = tokens.verify('Bearer ' + pair.accessToken)!;
  await auth.query("UPDATE auth.sessions SET expires_at=now()-interval '1 second' WHERE id=$1", [claims.sid]);
  expect((await refresh(pair.refreshToken)).status).toBe(401);
  expect((await call('GET', 'me', pair.accessToken)).status).toBe(401);
});

it('logs out the entire session and stores the JWT ID only until its expiry', async () => {
  const pair = await login();
  const claims = tokens.verify('Bearer ' + pair.accessToken)!;
  denyKeys.push(claims.jti);
  const newer = await refresh(pair.refreshToken);
  expect((await call('POST', 'auth/logout', pair.accessToken)).status).toBe(204);
  expect(await redis.expiretime(claims.jti)).toBe(claims.exp);
  expect((await call('GET', 'me', pair.accessToken)).status).toBe(401);
  expect((await call('GET', 'me', newer.data.accessToken)).status).toBe(401);
  expect((await refresh(newer.data.refreshToken)).status).toBe(401);
});

it('fails closed with Redis disconnected and persists logout for recovery', async () => {
  const pair = await login();
  const offline = connectRedis(true);
  offline.disconnect();
  const url = await listen(createAuth(auth, offline, secret));
  const degraded = await listen(createGateway({ auth: url, user: userUrl, catalog: catalogUrl, borrowing: borrowingUrl, notification: notificationUrl }));
  expect((await call('GET', 'me', pair.accessToken, undefined, degraded)).status).toBe(503);
  expect((await call('GET', 'books', undefined, undefined, degraded)).status).toBe(200);
  expect((await call('POST', 'auth/logout', pair.accessToken, undefined, degraded)).status).toBe(503);
  expect((await refresh(pair.refreshToken)).status).toBe(401);
});

it('restricts copy creation and isolates member loans across the gateway', async () => {
  const owner = (await login()).accessToken;
  const other = (await login(1)).accessToken;
  const staff = (await login(2)).accessToken;
  const member = tokens.verify('Bearer ' + owner)!.sub;
  const title = { ...book, id: 'b' + randomInt(100000000, 999999999) };
  const copy = { id: 'c' + randomInt(100000000, 999999999), bookId: title.id };
  for (const base of [gateway, borrowingUrl]) {
    expect((await call('POST', 'copies', other, copy, base)).status).toBe(403);
  }
  expect((await call('POST', 'copies', staff, copy)).status).toBe(404);
  expect((await call('POST', 'books', staff, title)).status).toBe(201);
  let added = false;
  try {
    const created = await call('POST', 'copies', staff, copy);
    added = created.status === 201;
    expect(created.status).toBe(201);
    expect((await call('POST', 'copies', staff, copy)).status).toBe(409);
    const body = { copyId: copy.id };
    expect((await call('POST', 'loans', owner, body)).status).toBe(400);
    expect((await call('POST', 'loans', owner, { ...body, memberId: member }, gateway, run)).status).toBe(400);
    const loan = await call('POST', 'loans', owner, body, gateway, run);
    expect(loan.status).toBe(201);
    expect(await call('POST', 'loans', owner, body, gateway, run)).toEqual(loan);
    expect((await call('GET', 'loans?active=true', owner)).data.items).toEqual([loan.data]);
    expect((await call('GET', 'loans?active=true', other)).data.items).toEqual([]);
    const outbox = await borrowing.query('SELECT event FROM borrowing.outbox WHERE loan_id=$1', [loan.data.id]);
    expect(outbox.rowCount).toBe(1);
    expect(outbox.rows[0].event.correlationId).toBe(run);
    await storeItem(notification, outbox.rows[0].event);
    expect((await call('GET', 'notifications')).status).toBe(401);
    expect((await call('GET', 'notifications', undefined, undefined, notificationUrl)).status).toBe(401);
    expect((await call('GET', 'notifications', other)).data.items).toEqual([]);
    expect((await call('GET', 'notifications', owner)).data.items).toMatchObject([
      { loanId: loan.data.id, correlationId: run },
    ]);
    const path = 'loans/' + loan.data.id + '/return';
    expect((await call('POST', path, other, {}, gateway, run)).status).toBe(403);
    expect((await call('POST', path, owner, {}, gateway, run)).status).toBe(200);
    expect((await call('GET', 'loans?active=true', owner)).data.items).toEqual([]);
  } finally {
    await notification.query('DELETE FROM notification.inbox WHERE recipient=$1', [member]);
    await borrowing.query('DELETE FROM borrowing.idempotency WHERE member_id=$1', [member]);
    await borrowing.query('DELETE FROM borrowing.loans WHERE member_id=$1', [member]);
    if (added) await borrowing.query('DELETE FROM borrowing.copies WHERE id=$1', [copy.id]);
    await catalog.query('DELETE FROM catalog.books WHERE id=$1', [title.id]);
  }
});
