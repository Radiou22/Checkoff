/* v8 ignore start -- démarrage du processus : le module est testé via configureApi() dans app.test.ts */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';

import { fromEnvInt } from '@checkoff/infra';

import { ApiModule, configureApi } from './app.js';

const app = await NestFactory.create<NestExpressApplication>(ApiModule, { bodyParser: false });
configureApi(app);
app.enableShutdownHooks();
await app.listen(fromEnvInt('PORT', 8080), '0.0.0.0');
/* v8 ignore stop */
