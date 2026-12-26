import { catalogExchange } from '@library/contracts';
import { databasePool, openRabbit, serve, supervise, waitForClose } from '@library/runtime';
import { createAnswerModel } from './ask/model';
import { AskBudget } from './ask/usage';
import { createSearch } from './app';
import { consumeBooks } from './consumer';
import { BookIndex } from './index-store';
import { rebuild } from './rebuild';

const index = new BookIndex();
const pool = databasePool('search', 'library_dev');
const model = createAnswerModel();
const budget = new AskBudget(pool);
const stop = new AbortController();
let bootstrapped = false;
const worker = supervise('search', async signal => {
  if (!bootstrapped) {
    await rebuild(index, undefined, 50, signal);
    bootstrapped = true;
  }
  const broker = await openRabbit(catalogExchange, 'search');
  try {
    await consumeBooks(broker, index);
    await waitForClose(broker, signal);
  } finally {
    await broker.close();
  }
}, stop.signal);

serve('search', createSearch(index, () => bootstrapped, { model, budget }), async () => {
  stop.abort();
  await worker;
  await Promise.all([index.close(), model.close?.(), pool.end()]);
});
