import { serve } from '@library/runtime';
import { createGateway } from './app';

serve('gateway', createGateway(), async () => {});
