import { randomInt, randomUUID } from 'node:crypto';
import { databasePool, transaction } from '@library/runtime';
import { migrate } from '../../apps/borrowing/src/migrate';
import { LoanRepository } from '../../apps/borrowing/src/repository';

const pools = Array.from({ length: 20 }, () => databasePool('borrowing', 'library_test'));
const db = pools[0]!;
const members = pools.map(() => randomUUID());
const owner = members[0]!;
const other = members[1]!;
const copies: string[] = [];
const book = 'b' + randomInt(1e8, 1e9);
const start = new Date('2026-12-24T22:31:02.345Z');
let time = start;
const repos = pools.map(pool => new LoanRepository(pool, () => time));
const loans = repos[0]!;
const checkout = (copyId: string) => ({ operation: 'checkout', copyId } as const);
const giveBack = (loanId: string) => ({ operation: 'return', loanId } as const);

async function addCopy() {
  const id = 'c' + randomInt(1e8, 1e9);
  expect(await loans.addCopy(id, book)).toBe(true);
  copies.push(id);
  return id;
}

beforeAll(() => transaction(db, migrate));
beforeEach(() => { time = start; });
afterAll(async () => {
  try {
    await db.query('DELETE FROM borrowing.idempotency WHERE member_id=ANY($1)', [members]);
    await db.query('DELETE FROM borrowing.loans WHERE member_id=ANY($1)', [members]);
    await db.query('DELETE FROM borrowing.copies WHERE id=ANY($1)', [copies]);
  } finally {
    await Promise.all(pools.map(pool => pool.end()));
  }
});

it('races 20 members on independent connections and persists exactly one open loan', async () => {
  const id = await addCopy();
  const pids = await Promise.all(pools.map(async pool =>
    (await pool.query('SELECT pg_backend_pid() AS pid')).rows[0].pid));
  expect(new Set(pids).size).toBe(20);
  // All connections are warm before dispatch. Each pool runs one attempt.
  const results = await Promise.all(repos.map((repo, i) =>
    repo.execute(members[i]!, 'same-key-per-member', checkout(id))));
  expect(results.filter(r => r.status === 201)).toHaveLength(1);
  const conflicts = results.filter(r => r.status === 409);
  expect(conflicts).toHaveLength(19);
  for (const r of conflicts) expect(r.body).toMatchObject({ error: { code: 'COPY_UNAVAILABLE' } });
  const open = await db.query(
    'SELECT id FROM borrowing.loans WHERE copy_id=$1 AND returned_at IS NULL', [id],
  );
  expect(open.rowCount).toBe(1);
  expect(results.find(r => r.status === 201)?.body).toMatchObject({ id: open.rows[0].id });
});

it('serializes identical keys, compares targets and allows two copies of one book', async () => {
  const first = await addCopy();
  const second = await addCopy();
  const key = randomUUID();
  const attempts = await Promise.all(repos.slice(0, 4).map(repo => repo.execute(owner, key, checkout(first))));
  expect(attempts[0]).toMatchObject({ status: 201, body: { dueAt: '2027-01-07T22:31:02.345Z' } });
  for (const result of attempts) expect(result).toEqual(attempts[0]);
  expect(await loans.execute(owner, key, checkout(second))).toMatchObject({
    status: 409, body: { error: { code: 'IDEMPOTENCY_MISMATCH' } },
  });
  expect((await loans.execute(other, key, checkout(second))).status).toBe(201);
  const open = await db.query('SELECT id FROM borrowing.loans WHERE copy_id=ANY($1) AND returned_at IS NULL',
    [[first, second]]);
  expect(open.rowCount).toBe(2);
});

it('locks returns, replays the saved instant, and allows reborrowing', async () => {
  const id = await addCopy();
  const key = randomUUID();
  const original = await loans.execute(owner, key, checkout(id));
  const action = giveBack((original.body as { id: string }).id);
  expect((await loans.execute(other, key, action)).status).toBe(403);
  time = new Date('2026-12-25T02:00:00Z');
  const results = await Promise.all([key, randomUUID()].map((k, i) =>
    repos[i]!.execute(owner, k, action)));
  expect(results.map(r => r.status).sort()).toEqual([200, 409]);
  const success = results.find(r => r.status === 200)!;
  expect(success.body).toMatchObject({ returnedAt: time.toISOString() });
  time = new Date('2026-12-26T12:00:00Z');
  const saved = await db.query("SELECT key FROM borrowing.idempotency WHERE member_id=$1 AND operation='return'", [owner]);
  expect(saved.rowCount).toBe(1);
  const used = saved.rows[0].key;
  expect(await loans.execute(owner, used, action)).toEqual(success);
  expect(await loans.execute(owner, used, giveBack(randomUUID()))).toMatchObject({
    status: 409, body: { error: { code: 'IDEMPOTENCY_MISMATCH' } },
  });
  expect(await loans.execute(owner, key, checkout(id))).toEqual(original);
  expect((await loans.execute(other, key, checkout(id))).status).toBe(201);
  expect((await loans.execute(owner, randomUUID(), action)).status).toBe(409);
  const row = await db.query('SELECT returned_at FROM borrowing.loans WHERE id=$1', [action.loanId]);
  expect(row.rows[0].returned_at.toISOString()).toEqual('2026-12-25T02:00:00.000Z');
});
