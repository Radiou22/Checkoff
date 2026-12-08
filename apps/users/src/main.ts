/* v8 ignore start -- démarrage du processus : le module est testé dans users.test.ts */
import 'reflect-metadata';

import { runService } from '@checkoff/service';

import { UsersModule } from './users.js';

await runService(UsersModule);
/* v8 ignore stop */
