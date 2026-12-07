/* v8 ignore start -- démarrage du processus : le module est testé dans jobs.test.ts */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';

import { JobsModule } from './jobs.js';

const app = await NestFactory.createApplicationContext(JobsModule);
app.enableShutdownHooks();
/* v8 ignore stop */
