/* v8 ignore start -- démarrage du processus : le module est testé dans stock.test.ts */
import 'reflect-metadata';

import { runService } from '@checkoff/service';

import { StockModule } from './stock.js';

await runService(StockModule);
/* v8 ignore stop */
