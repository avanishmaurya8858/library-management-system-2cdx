import { command, databasePool, type Database } from '@library/runtime';
import type { PoolClient } from 'pg';

export const createPool = (database: Database) => databasePool('catalog', database);
export const runCommand = (name: string, work: (client: PoolClient) => Promise<void>) =>
  command('catalog', name, work);
