import { bindHost, loanExchange, fineExchange } from '@library/contracts';
import { databasePool, httpApp, openRabbit, supervise, waitForClose } from '@library/runtime';
import { consume } from './consumer';

const pool = databasePool('notification', 'library_dev');
// Notifications run in a separate process with independent counters.
const listener = httpApp('notification', async () => {}).listen(3016, bindHost());

function listen(exchange: string) {
  return supervise('notification', async signal => {
    const broker = await openRabbit(exchange);
    try {
      await consume(broker, pool);
      await waitForClose(broker, signal);
    } finally {
      await broker.close();
    }
  });
}

void Promise.all([listen(loanExchange), listen(fineExchange)]).finally(async () => {
  listener.close();
  await pool.end();
});
