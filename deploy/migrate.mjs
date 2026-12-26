import { execFileSync } from 'node:child_process';

// Run one process per owner. Each existing command owns its transaction,
// migration lock, version ledger and exit code.
const run = entry => execFileSync(process.execPath, ['apps/' + entry + '.js'], {
  stdio: 'inherit', timeout: 30000,
});

run('catalog/dist/database/migrate');
for (const service of ['auth', 'user', 'borrowing', 'fine', 'notification', 'report', 'search']) {
  run(service + '/dist/migrate');
}
if (process.env.SEED_DEMO === 'true') {
  run('catalog/dist/database/seed');
  run('borrowing/dist/seed');
  run('auth/dist/librarian');
}
