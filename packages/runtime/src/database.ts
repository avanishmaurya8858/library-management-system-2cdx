import { containerNetwork, networkHost } from '@library/contracts';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { localPort, setting } from './config';
import { errorCode, log } from './http';

export type Database = 'library_dev' | 'library_test';
type Owner = 'catalog' | 'auth' | 'profile' | 'borrowing' | 'notification' | 'fine' | 'report' | 'search';

export function databasePool(owner: Owner, database: Database) {
  const pool = new Pool({
    host: networkHost('postgres'),
    port: localPort('CATALOG_DB_PORT', containerNetwork() ? 5432 : 5433),
    user: owner,
    password: setting(owner.toUpperCase() + '_PASSWORD'),
    database,
    max: 5,
    connectionTimeoutMillis: 1500,
    statement_timeout: 2000,
    query_timeout: 3000,
    idleTimeoutMillis: 10000,
  });
  pool.on('error', error => log(owner, 'database.idle_error', { code: errorCode(error) }));
  return pool;
}

export async function transaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken = false;
  const disconnected = () => { broken = true; };
  client.on('error', disconnected);
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      broken = true;
    }
    throw error;
  } finally {
    client.off('error', disconnected);
    client.release(broken);
  }
}

export async function migrateSchema(client: PoolClient, owner: Owner, directory: string) {
  // Schema names are fixed service constants, never supplied in HTTP requests.
  const lock = { catalog: 3004, auth: 3001, profile: 3002, borrowing: 3003, notification: 3006, fine: 3005, report: 3008, search: 3007 }[owner];
  await client.query('SELECT pg_advisory_xact_lock($1)', [lock]);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${owner}.schema_migrations (
      version text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  const files = await readdir(directory);
  for (const file of files.filter(name => /^\d+_.*\.sql$/.test(name)).sort()) {
    const applied = await client.query(
      `SELECT 1 FROM ${owner}.schema_migrations WHERE version = $1`, [file],
    );
    if (applied.rowCount) continue;
    await client.query(await readFile(join(directory, file), 'utf8'));
    await client.query(`INSERT INTO ${owner}.schema_migrations (version) VALUES ($1)`, [file]);
  }
}

export async function command(owner: Owner, name: string, work: (client: PoolClient) => Promise<void>) {
  let pool: Pool | undefined;
  try {
    pool = databasePool(owner, 'library_dev');
    await transaction(pool, work);
    log(owner, name + '.complete');
  } catch (error) {
    log(owner, name + '.failed', { code: errorCode(error) });
    process.exitCode = 1;
  } finally {
    await pool?.end();
  }
}
