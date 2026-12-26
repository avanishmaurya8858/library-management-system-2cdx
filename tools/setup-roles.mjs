import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const env = { ...parseEnv(readFileSync('.env', 'utf8')), ...process.env };
for (const role of ['auth', 'profile', 'borrowing', 'notification', 'fine', 'report', 'search']) {
  const name = role.toUpperCase() + '_PASSWORD';
  if (!env[name]) throw new Error('Run npm run local:setup first');
  const result = spawnSync('docker', [
    'compose', 'exec', '-T', '-e', name, 'postgres', 'psql',
    '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres',
  ], {
    env, timeout: 15000,
    input: `\\getenv password ${name}
      SELECT format('CREATE ROLE ${role} LOGIN PASSWORD %L', :'password')
      WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role}') \\gexec
      \\connect library_dev
      CREATE SCHEMA IF NOT EXISTS ${role} AUTHORIZATION ${role};
      \\connect library_test
      CREATE SCHEMA IF NOT EXISTS ${role} AUTHORIZATION ${role};`,
  });
  if (result.status !== 0) throw new Error('Could not provision ' + role + '. Check local Compose and .env.');
  console.log('Prepared ' + role + ' schema in development and test databases.');
}
