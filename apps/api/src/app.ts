import { Controller, Get, Header, Module, ServiceUnavailableException } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { cleanupOpenApiDoc } from 'nestjs-zod';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { Database, instanceId } from '@checkoff/infra';
import { configureService, Migrations, SharedRedis } from '@checkoff/service';

import { AuthGuard, Public } from './auth.js';
import { ArticlesClient, PaymentClient, StockClient, UsersClient } from './clients.js';
import {
  AuthController,
  CatalogController,
  LoyaltyController,
  RegistersController,
  ReportsController,
  SalesController,
  UsersController,
} from './controllers.js';
import { DisplayController, DisplaysController, DisplayService } from './display.js';
import { EventsController, LiveEvents } from './events.js';
import { LoyaltyService } from './loyalty.js';
import {
  PrintAgentController,
  PrintersController,
  PrintRequestsController,
  PrintService,
} from './printing.js';
import { ReportsService } from './reports.js';
import { SalesService } from './sales.js';
import { StoreController, StoreService } from './store.js';

/** En-têtes communs aux réponses de l'API : pas de cache, instance qui a répondu. */
function decorateApi(_request: IncomingMessage, response: ServerResponse, next: () => void): void {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Checkoff-Instance', instanceId());
  next();
}

@Controller()
@Public()
class OperationalController {
  constructor(
    private readonly db: Database,
    private readonly redis: SharedRedis,
  ) {}

  @Get('health')
  async health() {
    try {
      await Promise.all([
        this.db.pool.query('SELECT 1 FROM sales LIMIT 1'),
        this.redis.client.ping(),
      ]);
    } catch {
      throw new ServiceUnavailableException('PostgreSQL ou Redis indisponible.');
    }
    return { instance: instanceId(), service: 'api', status: 'ok' };
  }

  @Get('metrics')
  @Header('Content-Type', 'text/plain; version=0.0.4')
  async metrics() {
    const {
      rows: [row],
    } = await this.db.pool.query<{ failed: string; pending: string; sales: string }>(
      `SELECT (SELECT count(*) FROM sales WHERE paid_at IS NOT NULL) AS sales,
       (SELECT count(*) FROM deliveries WHERE status='pending') AS pending,
       (SELECT count(*) FROM deliveries WHERE status='failed') AS failed`,
    );
    return (
      `# TYPE checkoff_sales_paid gauge\ncheckoff_sales_paid ${row?.sales ?? '0'}\n` +
      `# TYPE checkoff_deliveries_pending gauge\ncheckoff_deliveries_pending ${row?.pending ?? '0'}\n` +
      `# TYPE checkoff_deliveries_failed gauge\ncheckoff_deliveries_failed ${row?.failed ?? '0'}\n`
    );
  }
}

@Module({
  controllers: [
    OperationalController,
    AuthController,
    UsersController,
    CatalogController,
    DisplayController,
    DisplaysController,
    EventsController,
    LoyaltyController,
    PrintAgentController,
    PrintersController,
    PrintRequestsController,
    RegistersController,
    ReportsController,
    SalesController,
    StoreController,
  ],
  providers: [
    Database,
    Migrations,
    SharedRedis,
    ArticlesClient,
    PaymentClient,
    StockClient,
    UsersClient,
    LiveEvents,
    DisplayService,
    LoyaltyService,
    PrintService,
    ReportsService,
    SalesService,
    StoreService,
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
export class ApiModule {}

/** Middlewares, validation, erreurs et Swagger : partagé par le démarrage et les tests. */
export function configureApi(app: NestExpressApplication): void {
  configureService(app);
  if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
  app.use('/api', helmet());
  app.use('/api', decorateApi);

  const origin = process.env.CORS_ORIGIN;
  if (origin) app.enableCors({ allowedHeaders: ['Authorization', 'Content-Type'], origin });
  const swaggerConfig = new DocumentBuilder()
    .setTitle('Checkoff')
    .setDescription('API de caisse et suivi des justificatifs')
    .setVersion('1.0.0')
    .addBearerAuth()
    .build();
  SwaggerModule.setup(
    'docs',
    app,
    () => cleanupOpenApiDoc(SwaggerModule.createDocument(app, swaggerConfig)),
    {
      jsonDocumentUrl: 'docs/openapi.json',
    },
  );
}
