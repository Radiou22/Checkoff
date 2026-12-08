import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import { Catch, HttpException, Logger } from '@nestjs/common';

import { DomainError } from '@checkoff/contracts';

interface Response {
  json(body: unknown): void;
  status(code: number): Response;
}

const logger = new Logger('HTTP');
const httpErrorCodes: Partial<Record<number, string>> = {
  400: 'invalid_input',
  404: 'route_not_found',
};

/**
 * Enveloppe d'erreur commune à tous les services : { error: { code, message } }.
 * Une erreur métier d'un microservice garde ainsi son code jusqu'au client de l'API.
 */
@Catch()
export class ServiceErrors implements ExceptionFilter {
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
    // Interblocage, sérialisation ou verrou indisponible : le client peut rejouer la requête.
    if (code === '40P01' || code === '40001' || code === '55P03') {
      response.status(503).json({
        error: { code: 'retry_transaction', message: 'Conflit temporaire. Réessayez la requête.' },
      });
      return;
    }
    logger.error(error instanceof Error ? error.message : 'Unexpected request error');
    response.status(500).json({ error: { code: 'internal_error', message: 'Erreur interne.' } });
  }
}
