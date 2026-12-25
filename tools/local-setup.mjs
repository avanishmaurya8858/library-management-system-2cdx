import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const current = existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {};
const template = parseEnv(readFileSync('.env.example', 'utf8'));
const additions = [];
for (const [name, defaultValue] of Object.entries(template)) {
  if (current[name]) continue;
  const value = defaultValue || randomBytes(32).toString('hex');
  additions.push(name + '=' + value);
}
if (additions.length) {
  appendFileSync('.env', '\n' + additions.join('\n') + '\n', { mode: 0o600 });
}
console.log('Local settings prepared. Keep .env private and reuse it with this volume.');
