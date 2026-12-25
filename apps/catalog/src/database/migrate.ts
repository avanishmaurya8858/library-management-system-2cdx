import { join } from 'node:path';
import type { PoolClient } from 'pg';
import { migrateSchema } from '@library/runtime';
import { runCommand } from './pool';

export const migrate = (client: PoolClient) =>
  migrateSchema(client, 'catalog', join(__dirname, '../../migrations'));

if (require.main === module) void runCommand('migrate', migrate);
