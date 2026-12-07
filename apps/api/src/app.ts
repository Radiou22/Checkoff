import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import {
  Catch,
  Controller,
  Get,
  Header,
  HttpException,
  Logger,
  Module,
  ServiceUnavailableException,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { cleanupOpenApiDoc, ZodValidationPipe } from 'nestjs-zod';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { DomainError } from '@checkoff/contracts';
import { Database, instanceId, required } from '@checkoff/infra';

import { AuthGuard, AuthService, Public } from './auth.js';
import { CatalogService } from './catalog.js';
import {
  AuthController,
  CatalogController,
  LoyaltyController,
  SalesController,
  UsersController,
} from './controllers.js';
import { DatabaseMigrations } from './migrations.js';
import { OpenFoodFactsService } from './open-food-facts.js';
import { SharedRedis } from './redis.js';
import { SalesService } from './sales.js';
import { StoreController, StoreService } from './store.js';

interface Response {
  json(body: unknown): void;
  status(code: number): Response;
}
const logger = new Logger('HTTP');
const httpErrorCodes: Partial<Record<number, string>> = {
  400: 'invalid_input',
  404: 'route_not_found',
};

/** En-têtes communs aux réponses de l'API : pas de cache, instance qui a répondu. */
function decorateApi(_request: IncomingMessage, response: ServerResponse, next: () => void): void {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Checkoff-Instance', instanceId());
  next();
}

@Catch()
class Errors implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    if (error instanceof DomainError) {
      response.status(error.status).json({ error: { code: error.code, message: error.message } });
      return;
    }
    if (error instanceof HttpException) {
      const status = error.getStatus();
      response.status(status).json({
        error: {
          code: httpErrorCodes[status] ?? 'http_error',
          message: status === 400 ? 'Paramètres ou corps JSON invalides.' : error.message,
        },
      });
      return;
    }
    const code = error instanceof Error && 'code' in error ? error.code : null;
    if (code === '40P01' || code === '40001' || code === '55P03') {
      response.status(503).json({
        error: {
          code: 'retry_transaction',
          message: 'Conflit temporaire. Réessayez la requête.',
        },
      });
      return;
    }
    logger.error(error instanceof Error ? error.message : 'Unexpected request error');
    response.status(500).json({ error: { code: 'internal_error', message: 'Erreur interne.' } });
  }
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
        this.db.pool.query('SELECT 1 FROM catalog_revision'),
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
    LoyaltyController,
    SalesController,
    StoreController,
  ],
  imports: [
    JwtModule.registerAsync({
      useFactory: () => ({
        secret: required('JWT_SECRET', 32),
        signOptions: { algorithm: 'HS256', audience: 'checkoff-front', issuer: 'checkoff-api' },
        verifyOptions: {
          algorithms: ['HS256'],
          audience: 'checkoff-front',
          issuer: 'checkoff-api',
        },
      }),
    }),
  ],
  providers: [
    Database,
    DatabaseMigrations,
    SharedRedis,
    CatalogService,
    OpenFoodFactsService,
    AuthService,
    SalesService,
    StoreService,
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
export class ApiModule {}

/** Middlewares, validation, erreurs et Swagger : partagé par le démarrage et les tests. */
export function configureApi(app: NestExpressApplication): void {
  app.useBodyParser('json', { limit: '512kb' });
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
  app.useGlobalFilters(new Errors());
  app.useGlobalPipes(new ZodValidationPipe());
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
