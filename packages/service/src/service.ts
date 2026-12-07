import type { DynamicModule, Type } from '@nestjs/common';
import { Controller, Get, Optional, ServiceUnavailableException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ZodValidationPipe } from 'nestjs-zod';

import { Database, fromEnvInt, instanceId } from '@checkoff/infra';

import { ServiceErrors } from './errors.js';
import { Open } from './internal.js';
import { SharedRedis } from './redis.js';

/** Corps JSON limité, erreurs communes et validation Zod : partagé par le démarrage et les tests. */
export function configureService(app: NestExpressApplication): void {
  app.useBodyParser('json', { limit: '512kb' });
  app.disable('x-powered-by');
  app.useGlobalFilters(new ServiceErrors());
  app.useGlobalPipes(new ZodValidationPipe());
}

/** Contrôleur /health d'un service : vérifie PostgreSQL et Redis quand le service les utilise. */
export function healthController(service: string): Type {
  @Controller()
  @Open()
  class HealthController {
    constructor(
      @Optional() private readonly db?: Database,
      @Optional() private readonly redis?: SharedRedis,
    ) {}

    @Get('health')
    async health() {
      try {
        await Promise.all([this.db?.pool.query('SELECT 1'), this.redis?.client.ping()]);
      } catch {
        throw new ServiceUnavailableException('PostgreSQL ou Redis indisponible.');
      }
      return { instance: instanceId(), service, status: 'ok' };
    }
  }
  return HealthController;
}

/* v8 ignore start -- démarrage du processus : chaque service est testé via configureService() */
export async function runService(module: DynamicModule | Type): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(module, { bodyParser: false });
  configureService(app);
  app.enableShutdownHooks();
  await app.listen(fromEnvInt('PORT', 8080), '0.0.0.0');
}
/* v8 ignore stop */
