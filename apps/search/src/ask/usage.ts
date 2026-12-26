import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { transaction } from '@library/runtime';

export const inputCap = 512;
export const outputCap = 96;
export const reservation = inputCap + outputCap;
export type Outcome = 'answered' | 'abstained' | 'failed' | 'cancelled' | 'timeout';

export class Usage {
  input = 0;
  output = 0;

  consume(input: number, output: number) {
    if (![input, output].every(n => Number.isSafeInteger(n) && n >= 0) ||
        this.input + input > inputCap || this.output + output > outputCap) {
      throw new Error('Model token limit');
    }
    this.input += input;
    this.output += output;
  }
}

export class AskBudget {
  constructor(private readonly pool: Pool) {}

  async reserve(member: string) {
    return transaction(this.pool, async client => {
      // Serialize admission per verified subject across Search instances. Release
      // the lock before retrieval or inference. Pending rows cost the full cap.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,3007))', [member]);
      const id = randomUUID();
      const result = await client.query(
        `INSERT INTO search.ask_usage(id,member_id,reserved)
         SELECT $2::uuid,$1::uuid,$3::int FROM search.ask_usage
         WHERE member_id=$1 AND started_at > statement_timestamp() - interval '1 hour'
         HAVING count(*) < 30
           AND count(*) FILTER (WHERE outcome='pending'
             AND started_at > statement_timestamp() - interval '1 minute') < 2
           AND coalesce(sum(coalesce(input_tokens + output_tokens, reserved)),0) + $3::int <= 4096`,
        [member, id, reservation],
      );
      return result.rowCount ? id : undefined;
    });
  }

  async settle(id: string, usage: Usage, outcome: Outcome) {
    const settled = await this.pool.query(
      `UPDATE search.ask_usage SET input_tokens=$2,output_tokens=$3,outcome=$4
       WHERE id=$1 AND outcome='pending'`, [id, usage.input, usage.output, outcome]);
    if (settled.rowCount !== 1) throw new Error('Usage reservation already settled');
  }
}
