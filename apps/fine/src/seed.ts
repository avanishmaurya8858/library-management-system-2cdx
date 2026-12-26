import { z } from 'zod';
import { command } from '@library/runtime';

void command('fine', 'seed', async client => {
  const member = z.uuid().parse(process.argv[2]);
  const amount = z.coerce.number().int().positive().max(2147483647).parse(process.argv[3]);
  await client.query(
    `INSERT INTO fine.ledger(member_id,amount_paise) VALUES ($1,$2)
     ON CONFLICT(member_id) WHERE loan_id IS NULL DO NOTHING`, [member, amount],
  );
});
