import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { AddressInfo } from 'node:net';

import { ArticlesModule } from '@checkoff/articles';
import { actorHeader, displayHeader, printerHeader } from '@checkoff/contracts';
import { PaymentModule } from '@checkoff/payment';
import { internalHeader } from '@checkoff/service';
import type { TestService as Service } from '@checkoff/service/testing';
import { startTestService } from '@checkoff/service/testing';
import { StockModule } from '@checkoff/stock';
import type { PdfStub } from '@checkoff/testing';
import { resetDatabase, resetRedis, startPdfStub, testEnvironment } from '@checkoff/testing';
import { UsersModule } from '@checkoff/users';

import { ApiModule, configureApi } from './app.js';

async function listen(app: NestExpressApplication): Promise<string> {
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

/**
 * Démarre l'API complète (guards, validation, filtres, Swagger) et ses microservices users, stock,
 * payment et articles, sur une base et un Redis dédiés au fichier de test. Les suites peuvent
 * ainsi tourner en parallèle sans se gêner ; seul receipt est remplacé par un bouchon.
 */
export interface TestApi {
  close: () => Promise<void>;
  login: (username?: string, password?: string) => Promise<string>;
  pdf: PdfStub;
  request: (path: string, options?: RequestOptions) => Promise<Response>;
  url: string;
}

interface RequestOptions {
  body?: unknown;
  method?: string;
  token?: string;
}

export async function startApi(name: string, redisIndex: number): Promise<TestApi> {
  Object.assign(process.env, testEnvironment);
  await resetDatabase(`api_${name}`);
  await resetRedis(redisIndex);
  const pdf = await startPdfStub();
  // Ordre de démarrage : articles appelle stock, l'API appelle tous les autres.
  const services: Service[] = [];
  for (const [module, key] of [
    [UsersModule, 'USERS_URL'],
    [StockModule, 'STOCK_URL'],
    [PaymentModule, 'PAYMENT_URL'],
    [ArticlesModule, 'ARTICLES_URL'],
  ] as const) {
    const service = await startTestService(module);
    process.env[key] = service.url;
    services.push(service);
  }
  const app = await NestFactory.create<NestExpressApplication>(ApiModule, {
    bodyParser: false,
    logger: false,
  });
  configureApi(app);
  const url = await listen(app);

  const usersUrl = services[0]?.url ?? '';

  /**
   * Rejoue la passerelle Caddy : forward_auth vers users pour /api/* sauf la connexion, puis
   * transmission de l'acteur (ou de l'imprimante) et du secret interne à l'API. Un refus de users est renvoyé tel quel.
   */
  const request = async (path: string, { body, method = 'GET', token }: RequestOptions = {}) => {
    const headers = new Headers({ [internalHeader]: testEnvironment.INTERNAL_TOKEN });
    const authorization = token ? `Bearer ${token}` : '';
    if (path.startsWith('/api/') && path !== '/api/auth/login') {
      const check = await fetch(`${usersUrl}/internal/forward-auth`, {
        headers: {
          authorization,
          [internalHeader]: testEnvironment.INTERNAL_TOKEN,
          'x-forwarded-uri': path,
        },
      });
      if (!check.ok) return check;
      // Un jeton d'appareil (afficheur, imprimante) donne cet appareil, une session un acteur :
      // jamais les deux.
      for (const header of [actorHeader, displayHeader, printerHeader]) {
        const value = check.headers.get(header);
        if (value) headers.set(header, value);
      }
    }
    if (authorization) headers.set('authorization', authorization);
    if (body !== undefined) headers.set('content-type', 'application/json');
    return fetch(url + path, {
      body: body === undefined ? undefined : JSON.stringify(body),
      headers,
      method,
    });
  };

  return {
    close: async () => {
      await app.close();
      for (const service of services) await service.close();
      await pdf.close();
    },
    login: async (
      username = testEnvironment.ADMIN_USERNAME,
      password = testEnvironment.ADMIN_PASSWORD,
    ) => {
      const response = await request('/api/auth/login', {
        body: { password, username },
        method: 'POST',
      });
      if (response.status !== 201) throw new Error(`Connexion refusée (${response.status}).`);
      const { token } = (await response.json()) as { token: string };
      return token;
    },
    pdf,
    request,
    url,
  };
}

/** Lit le code d'erreur de l'enveloppe { error: { code, message } } de l'API. */
export async function errorCode(response: Response): Promise<string> {
  const body = (await response.json()) as { error: { code: string } };
  return body.error.code;
}
