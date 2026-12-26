import type { Pool } from 'pg';
import type { LoanEvent } from '@library/contracts';
import { relayPending } from '@library/runtime';

export { backoff } from '@library/runtime';

export function relayOne(pool: Pool, publish: (event: LoanEvent) => Promise<void>, loanId?: string) {
  return relayPending(pool, 'borrowing', publish, loanId);
}
