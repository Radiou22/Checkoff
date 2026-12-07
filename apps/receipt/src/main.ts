/* v8 ignore start -- démarrage du processus : le module est testé via configureReceipt() */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';

import { fromEnvInt } from '@checkoff/infra';

import { configureReceipt, ReceiptModule } from './receipt.js';

const app = await NestFactory.create<NestExpressApplication>(ReceiptModule, { bodyParser: false });
configureReceipt(app);
app.enableShutdownHooks();
await app.listen(fromEnvInt('PORT', 8080), '0.0.0.0');
/* v8 ignore stop */
