import { serve } from '@library/runtime';
import { createApp } from './app';
import { createPool } from './database/pool';

const pool = createPool('library_dev');
serve('catalog', createApp(pool), () => pool.end());
