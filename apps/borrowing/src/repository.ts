import { randomUUID } from 'node:crypto';
import { loanEvent } from '@library/contracts';
import type { Pool, PoolClient } from 'pg';
import { transaction } from '@library/runtime';
import { dueAt } from './inputs';

type Result = { status: number; body: object };
type Action = { operation: 'checkout'; copyId: string } | { operation: 'return'; loanId: string };

function rejection(status: number, code: string, message: string): Result {
  return { status, body: { error: { code, message } } };
}

export class LoanRepository {
  constructor(private readonly pool: Pool, private readonly clock = () => new Date()) {}

  ready() {
    return this.pool.query(`SELECT l.id, c.book_id, i.response FROM borrowing.loans l,
      borrowing.copies c, borrowing.idempotency i, borrowing.outbox o LIMIT 0`);
  }

  async addCopy(id: string, bookId: string) {
    const result = await this.pool.query(
      'INSERT INTO borrowing.copies(id,book_id) VALUES ($1,$2) ON CONFLICT(id) DO NOTHING', [id, bookId],
    );
    return result.rowCount === 1;
  }

  async active(member: string) {
    const result = await this.pool.query(
      `SELECT id, copy_id AS "copyId", due_at AS "dueAt" FROM borrowing.loans
       WHERE member_id=$1 AND returned_at IS NULL ORDER BY due_at, id`, [member],
    );
    return result.rows;
  }

  async replay(member: string, key: string, action: Action, db: Pool | PoolClient = this.pool): Promise<Result | undefined> {
    const saved = await db.query<{ matches: boolean; status: number; response: object }>(
      `SELECT request=$4::jsonb AS matches, status, response FROM borrowing.idempotency
       WHERE member_id=$1 AND operation=$2 AND key=$3`, [member, action.operation, key, action],
    );
    const prior = saved.rows[0];
    if (!prior) return;
    if (!prior.matches) return rejection(409, 'IDEMPOTENCY_MISMATCH', 'Key used for another request');
    return { status: prior.status, body: prior.response };
  }

  execute(member: string, key: string, action: Action, correlationId: string = randomUUID()): Promise<Result> {
    return transaction(this.pool, async client => {
      const scope = [member, action.operation, key];
      // A hash collision only delays unrelated requests. Lookup uses the full key.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [JSON.stringify(scope)]);
      // Recheck under the lock in case another checkout committed while Fine was responding.
      const prior = await this.replay(member, key, action, client);
      if (prior) return prior;

      const result = action.operation === 'checkout'
        ? await this.checkout(client, member, action.copyId)
        : await this.giveBack(client, member, action.loanId);
      if (result.status < 300) {
        const { id } = result.body as { id: string };
        await this.enqueue(client, id, correlationId);
        await client.query(
          `INSERT INTO borrowing.idempotency(member_id,operation,key,request,status,response)
           VALUES ($1,$2,$3,$4,$5,$6)`, [...scope, action, result.status, result.body],
        );
      }
      return result;
    });
  }

  private async enqueue(client: PoolClient, id: string, correlationId: string) {
    const snapshot = await client.query(
      `SELECT l.*, c.book_id FROM borrowing.loans l JOIN borrowing.copies c ON c.id=l.copy_id
       WHERE l.id=$1`, [id],
    );
    const loan = snapshot.rows[0];
    const returnedAt = loan.returned_at?.toISOString();
    const event = loanEvent.parse({
      eventId: randomUUID(), aggregateId: id, correlationId,
      type: returnedAt ? 'LoanReturned.v1' : 'LoanOpened.v1',
      version: returnedAt ? 2 : 1, occurredAt: returnedAt ?? loan.borrowed_at.toISOString(),
      data: {
        loanId: id, memberId: loan.member_id, bookId: loan.book_id, copyId: loan.copy_id,
        dueAt: loan.due_at.toISOString(), ...(returnedAt ? { returnedAt } : {}),
      },
    });
    await client.query(
      'INSERT INTO borrowing.outbox(event_id,loan_id,version,event) VALUES ($1,$2,$3,$4)',
      [event.eventId, id, event.version, event],
    );
  }

  private async checkout(client: PoolClient, member: string, copyId: string): Promise<Result> {
    const copy = await client.query('SELECT 1 FROM borrowing.copies WHERE id=$1', [copyId]);
    if (!copy.rowCount) return rejection(404, 'COPY_NOT_FOUND', 'Unknown copy');
    const start = this.clock();
    const due = dueAt(start);
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO borrowing.loans(copy_id,member_id,borrowed_at,due_at) VALUES ($1,$2,$3,$4)
       ON CONFLICT (copy_id) WHERE returned_at IS NULL DO NOTHING RETURNING id`,
      [copyId, member, start, due],
    );
    const loan = inserted.rows[0];
    if (!loan) return rejection(409, 'COPY_UNAVAILABLE', 'Copy already on loan');
    return { status: 201, body: { id: loan.id, copyId, dueAt: due.toISOString() } };
  }

  private async giveBack(client: PoolClient, member: string, id: string): Promise<Result> {
    const result = await client.query(
      'SELECT member_id, returned_at FROM borrowing.loans WHERE id=$1 FOR UPDATE', [id],
    );
    const loan = result.rows[0];
    if (!loan) return rejection(404, 'LOAN_NOT_FOUND', 'Unknown loan');
    if (loan.member_id !== member) return rejection(403, 'FORBIDDEN', 'Only the borrower can return this loan');
    if (loan.returned_at) return rejection(409, 'ALREADY_RETURNED', 'Loan already returned');
    const returnedAt = this.clock().toISOString();
    await client.query('UPDATE borrowing.loans SET returned_at=$2 WHERE id=$1', [id, returnedAt]);
    return { status: 200, body: { id, returnedAt } };
  }
}
