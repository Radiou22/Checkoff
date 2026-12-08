/* v8 ignore start -- démarrage du processus : le module est testé dans payment.test.ts */
import 'reflect-metadata';

import { runService } from '@checkoff/service';

import { PaymentModule } from './payment.js';

await runService(PaymentModule);
/* v8 ignore stop */
