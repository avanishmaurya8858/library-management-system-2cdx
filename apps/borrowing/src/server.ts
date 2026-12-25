import { databasePool, serve } from '@library/runtime';
import { createBorrowing } from './app';

const pool = databasePool('borrowing', 'library_dev');
serve('borrowing', createBorrowing(pool), () => pool.end());
