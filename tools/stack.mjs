import { execFileSync } from 'node:child_process';
import { delimiter } from 'node:path';

const [profile, action] = process.argv.slice(2);
if (!['minimal', 'full'].includes(profile) ||
    !['up', 'down', 'build', 'infra', 'migrate', 'stop', 'ps'].includes(action)) {
  throw new Error('Usage: node tools/stack.mjs minimal|full up|down|build|infra|migrate|stop|ps');
}
const env = {
  ...process.env,
  COMPOSE_PROJECT_NAME: process.env.COMPOSE_PROJECT_NAME || 'library-demo',
  COMPOSE_FILE: ['compose.yaml', 'compose.stack.yaml'].join(delimiter),
  COMPOSE_PROFILES: profile,
  GATEWAY_SCOPE: profile === 'minimal' ? 'checkout' : 'full',
};
function run(program, ...args) {
  execFileSync(program, args, { env, stdio: 'inherit', timeout: 900000 });
}
const compose = (...args) => run('docker', 'compose', ...args);
const infra = ['postgres', 'redis', 'rabbitmq'];
const apps = ['gateway', 'auth', 'catalog', 'borrowing', 'fine'];
if (profile === 'full') {
  infra.push('elasticsearch');
  apps.push('user', 'notification', 'search', 'report');
}

try {
  if (action === 'down') compose('--profile', 'full', 'down', '--timeout', '20');
  if (action === 'stop') compose('--profile', 'full', 'stop', '--timeout', '20',
    ...apps, 'loan-relay', 'catalog-relay', 'notification-worker', 'grafana', 'prometheus');
  if (action === 'ps') compose('ps');
  if (['up', 'build'].includes(action)) compose('build', 'migrate', ...apps);
  if (['up', 'infra'].includes(action)) {
    compose('up', '-d', '--wait', '--wait-timeout', '210', ...infra);
    run(process.execPath, 'tools/setup-roles.mjs');
  }
  if (['up', 'migrate'].includes(action)) compose('run', '--rm', '--no-deps', 'migrate');
  if (action === 'up') compose('up', '-d', '--no-build', '--wait', '--wait-timeout', '210');
} catch {
  console.error('Stack command failed. Check the Compose output above. Existing volumes were preserved.');
  process.exitCode = 1;
}
