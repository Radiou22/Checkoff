import type { Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { AddressInfo } from 'node:net';

import { internalHeader } from './internal.js';
import { configureService } from './service.js';

export interface TestService {
  close: () => Promise<void>;
  /** Appel interne : le jeton est ajouté sauf si `token` vaut null. */
  request: (path: string, options?: TestRequest) => Promise<Response>;
  url: string;
}

interface TestRequest {
  body?: unknown;
  headers?: Record<string, string>;
  method?: string;
  token?: null | string;
}

/**
 * Démarre un microservice complet (garde interne, validation, erreurs) sur un port libre, avec
 * l'environnement déjà renseigné par le test (base, Redis, INTERNAL_TOKEN, URL des autres services).
 */
export async function startTestService(module: Type): Promise<TestService> {
  const app = await NestFactory.create<NestExpressApplication>(module, {
    bodyParser: false,
    logger: false,
  });
  configureService(app);
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  const url = `http://127.0.0.1:${port}`;

  return {
    close: () => app.close(),
    request: (
      path,
      { body, headers: extra, method = 'GET', token = process.env.INTERNAL_TOKEN } = {},
    ) => {
      const headers = new Headers(extra);
      if (token) headers.set(internalHeader, token);
      if (body !== undefined) headers.set('content-type', 'application/json');
      return fetch(url + path, {
        body: body === undefined ? undefined : JSON.stringify(body),
        headers,
        method,
      });
    },
    url,
  };
}

/** Code de l'enveloppe d'erreur { error: { code, message } }. */
export async function errorCode(response: Response): Promise<string> {
  const body = (await response.json()) as { error: { code: string } };
  return body.error.code;
}
