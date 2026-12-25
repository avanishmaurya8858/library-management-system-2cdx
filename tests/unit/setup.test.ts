import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';

it('adds missing settings once and preserves existing configuration byte for byte', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'library-config-'));
  const file = join(cwd, '.env');
  const original = 'CATALOG_PASSWORD=' + randomBytes(32).toString('hex') + '\nCATALOG_DB_PORT=6000\n';
  const setup = () => execFileSync(process.execPath, [resolve('tools/local-setup.mjs')], { cwd, timeout: 5000 });
  try {
    copyFileSync('.env.example', join(cwd, '.env.example'));
    writeFileSync(file, original);
    setup();
    const first = readFileSync(file, 'utf8');
    expect(first.startsWith(original)).toBe(true);
    expect(parseEnv(first).JWT_SECRET?.length).toBe(64);
    setup();
    expect(readFileSync(file, 'utf8') === first).toBe(true);
  } finally {
    rmSync(file, { force: true });
    rmSync(join(cwd, '.env.example'), { force: true });
    rmdirSync(cwd);
  }
});
