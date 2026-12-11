import { Redis } from 'ioredis';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';

/**
 * Outils partagés des tests d'intégration. Ils supposent les services de
 * `docker-compose.test.yml` (pnpm test:services) ou des URL équivalentes fournies par la CI.
 */

const postgresUrl = process.env.TEST_POSTGRES_URL ?? 'postgres://checkoff:checkoff@127.0.0.1:55432';
const redisUrl = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:56379';

export const internalToken = 'test-internal-token-'.padEnd(40, 'x');

/** Variables communes aux applications back-end pendant les tests. */
export const testEnvironment = {
  ADMIN_PASSWORD: 'admin-password-for-tests',
  ADMIN_USERNAME: 'admin',
  // Chaque fichier de test démarre l'API et quatre microservices, chacun avec son pool.
  DB_POOL_SIZE: '3',
  INTERNAL_TOKEN: internalToken,
  JWT_SECRET: 'test-jwt-secret-'.padEnd(48, 'x'),
  MAIL_FROM: 'checkoff@example.test',
  SMTP_URL: process.env.TEST_SMTP_URL ?? 'smtp://127.0.0.1:51025',
  STORE_NAME: 'Checkoff test',
};

/** URL de l'API HTTP de Mailpit pour lire les messages envoyés pendant les tests. */
export const mailpitUrl = process.env.TEST_MAILPIT_URL ?? 'http://127.0.0.1:58025';

const schema = new URL('../../../infra/db/001-init.sql', import.meta.url);

/**
 * Recrée la base `checkoff_<name>` à partir du script d'initialisation de Compose, puis renseigne
 * DATABASE_URL. Chaque application de test a sa propre base : les suites peuvent tourner en parallèle.
 */
export async function resetDatabase(name: string): Promise<string> {
  const database = `checkoff_${name.replaceAll(/\W/g, '_')}`;
  const admin = new pg.Client({ connectionString: `${postgresUrl}/checkoff` });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${database}`);
  } finally {
    await admin.end();
  }
  const url = `${postgresUrl}/${database}`;
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(await readFile(schema, 'utf8'));
  } finally {
    await client.end();
  }
  process.env.DATABASE_URL = url;
  return url;
}

/** Vide la base Redis numéro `index` et renseigne REDIS_URL. */
export async function resetRedis(index: number): Promise<string> {
  const url = `${redisUrl}/${index}`;
  const client = new Redis(url);
  try {
    await client.flushdb();
  } finally {
    client.disconnect();
  }
  process.env.REDIS_URL = url;
  return url;
}

export interface PdfStub {
  close: () => Promise<void>;
  payloads: unknown[];
  url: string;
}

/**
 * Remplace le microservice receipt : vérifie le jeton interne et répond un PDF minimal, ou un
 * ticket ESC/POS minimal sur la route de l'imprimante.
 * Le rendu réel est testé dans apps/receipt.
 */
export async function startPdfStub(): Promise<PdfStub> {
  const payloads: unknown[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      if (request.headers['x-checkoff-internal'] !== internalToken) {
        response.writeHead(401).end();
        return;
      }
      payloads.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      if (request.url === '/internal/receipt/escpos') {
        // Ticket ESC/POS minimal : initialisation de l'imprimante puis coupe.
        response
          .writeHead(200, { 'content-type': 'application/octet-stream' })
          .end(Buffer.from([0x1b, 0x40, 0x1d, 0x56, 66, 4]));
        return;
      }
      response.writeHead(200, { 'content-type': 'application/pdf' }).end('%PDF-1.7 test');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}`;
  process.env.RECEIPT_URL = url;
  return {
    close: () =>
      new Promise((resolve) =>
        server.close(() => {
          resolve();
        }),
      ),
    payloads,
    url,
  };
}
