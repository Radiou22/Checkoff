import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { AddressInfo } from 'node:net';

import type { PdfStub } from '@checkoff/testing';
import { resetDatabase, resetRedis, startPdfStub, testEnvironment } from '@checkoff/testing';

import { ApiModule, configureApi } from './app.js';

/**
 * Démarre l'API complète (guards, validation, filtres, Swagger) sur une base et un Redis dédiés
 * au fichier de test. Les suites peuvent ainsi tourner en parallèle sans se gêner.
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
  const app = await NestFactory.create<NestExpressApplication>(ApiModule, {
    bodyParser: false,
    logger: false,
  });
  configureApi(app);
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  const url = `http://127.0.0.1:${port}`;

  const request = (path: string, { body, method = 'GET', token }: RequestOptions = {}) => {
    const headers = new Headers();
    if (token) headers.set('authorization', `Bearer ${token}`);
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
