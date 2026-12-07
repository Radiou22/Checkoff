/* v8 ignore start -- démarrage du processus : le module est testé dans articles.test.ts */
import 'reflect-metadata';

import { runService } from '@checkoff/service';

import { ArticlesModule } from './articles.js';

await runService(ArticlesModule);
/* v8 ignore stop */
