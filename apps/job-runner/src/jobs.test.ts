import type { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { configureReceipt, ReceiptModule } from '@checkoff/receipt';
import { mailpitUrl, resetDatabase, resetRedis, testEnvironment } from '@checkoff/testing';

import { JobsModule } from './jobs.js';

let db: pg.Pool;
let receipt: NestExpressApplication;
let app: INestApplicationContext | undefined;

/** Prépare une vente payée, associée à une carte, avec une demande d'envoi en attente. */
async function paidSaleWithDelivery(
  email: string,
): Promise<{ cardId: string; deliveryId: string }> {
  const {
    rows: [account],
  } = await db.query<{ id: string }>(
    `INSERT INTO accounts (username, role, salt, password_hash)
     VALUES ('caissier-' || gen_random_uuid(), 'cashier', '\\x00', '\\x00') RETURNING id`,
  );
  const {
    rows: [card],
  } = await db.query<{ id: string }>(
    'INSERT INTO loyalty_cards (code, email) VALUES (gen_random_uuid()::text, $1) RETURNING id',
    [email],
  );
  const {
    rows: [sale],
  } = await db.query<{ id: string }>(
    `INSERT INTO sales (cashier_id, loyalty_id, paid_at, seller, payment)
     VALUES ($1, $2, now(), '{"address":"","name":"Checkoff","taxId":""}',
       jsonb_build_object('method', 'card', 'amountCents', 240, 'tenderedCents', 240,
         'changeCents', 0, 'reference', 'PAY-0123456789AB', 'processedAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))
     RETURNING id`,
    [account?.id, card?.id],
  );
  await db.query(
    `INSERT INTO sale_lines (sale_id, gencod, name, brand, category, unit_price_cents, vat_rate_bps, quantity)
     VALUES ($1, '3760123456789', 'Pommes Pink Lady', 'Verger', 'Fruits', 240, 550, 1)`,
    [sale?.id],
  );
  const {
    rows: [delivery],
  } = await db.query<{ id: string }>(
    "INSERT INTO deliveries (sale_id, type) VALUES ($1, 'ticket') RETURNING id",
    [sale?.id],
  );
  if (!card || !delivery) throw new Error('Données de test manquantes.');
  return { cardId: card.id, deliveryId: delivery.id };
}

async function waitForStatus(id: string, expected: string): Promise<Record<string, unknown>> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const {
      rows: [row],
    } = await db.query<Record<string, unknown>>(
      'SELECT status, attempts, last_error AS "lastError", worker_instance AS "workerInstance" FROM deliveries WHERE id=$1',
      [id],
    );
    if (row?.status === expected) return row;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`L’envoi ${id} n’a pas atteint le statut ${expected}.`);
}

async function waitForError(id: string): Promise<Record<string, unknown>> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const {
      rows: [row],
    } = await db.query<Record<string, unknown>>(
      'SELECT status, last_error AS "lastError" FROM deliveries WHERE id=$1',
      [id],
    );
    if (row?.lastError) return row;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`L’envoi ${id} n’a enregistré aucune erreur.`);
}

beforeAll(async () => {
  Object.assign(process.env, testEnvironment, { DISPATCH_INTERVAL_MS: '100', WORKER_MODE: 'both' });
  db = new pg.Pool({ connectionString: await resetDatabase('jobs') });
  // Schéma complet : en production, l'API et les microservices appliquent ces migrations.
  for (const migration of [
    '002-openfoodfacts',
    '003-store-settings',
    '004-product-photos',
    '005-service-boundaries',
    '006-payment-references',
    '007-article-deletion',
    '008-card-payments',
    '009-checkout-resumption',
    '010-checkout-attempt',
  ]) {
    await db.query(
      await readFile(new URL(`../../../infra/db/${migration}.sql`, import.meta.url), 'utf8'),
    );
  }
  await resetRedis(5);
  // Vrai service receipt : il rend le PDF et l'envoie à Mailpit.
  receipt = await NestFactory.create<NestExpressApplication>(ReceiptModule, {
    bodyParser: false,
    logger: false,
  });
  configureReceipt(receipt);
  await receipt.listen(0, '127.0.0.1');
  const { port } = receipt.getHttpServer().address() as AddressInfo;
  process.env.RECEIPT_URL = `http://127.0.0.1:${port}`;
  await fetch(`${mailpitUrl}/api/v1/messages`, { method: 'DELETE' });
  app = await NestFactory.createApplicationContext(JobsModule, { logger: false });
});

afterAll(async () => {
  await app?.close();
  await receipt.close();
  await db.end();
});

describe('job runner', () => {
  it('publie la demande et fait envoyer le PDF une seule fois par le service receipt', async () => {
    const { deliveryId } = await paidSaleWithDelivery('client@example.test');
    const sent = await waitForStatus(deliveryId, 'sent');
    expect(sent).toMatchObject({ attempts: 1, lastError: null });
    expect(sent.workerInstance).toBeTruthy();

    const search = await fetch(
      `${mailpitUrl}/api/v1/search?query=${encodeURIComponent('to:client@example.test')}`,
    );
    const { messages } = (await search.json()) as {
      messages: { Attachments: number; MessageID: string; Subject: string }[];
    };
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      Attachments: 1,
      MessageID: `${deliveryId}-1@checkoff.local`,
      Subject: 'Votre ticket de caisse',
    });
  });

  it('garde l’envoi en attente quand le service receipt est injoignable', async () => {
    const url = process.env.RECEIPT_URL;
    process.env.RECEIPT_URL = 'http://127.0.0.1:9';
    try {
      const { deliveryId } = await paidSaleWithDelivery('attente@example.test');
      const pending = await waitForError(deliveryId);
      expect(pending).toMatchObject({
        lastError: 'Le service de justificatifs est momentanément indisponible.',
        status: 'pending',
      });
    } finally {
      process.env.RECEIPT_URL = url;
    }
  });

  it('abandonne l’envoi si la carte a été retirée entre-temps', async () => {
    const { cardId, deliveryId } = await paidSaleWithDelivery('retire@example.test');
    await db.query('UPDATE sales SET loyalty_id = NULL WHERE loyalty_id = $1', [cardId]);
    await db.query('DELETE FROM loyalty_cards WHERE id = $1', [cardId]);
    const failed = await waitForStatus(deliveryId, 'failed');
    expect(failed.lastError).toBe('La carte de fidélité a été retirée.');
  });
});

describe('configuration du job runner', () => {
  it('refuse un mode de travail inconnu', async () => {
    process.env.WORKER_MODE = 'tout';
    await expect(
      NestFactory.createApplicationContext(JobsModule, { logger: false }),
    ).rejects.toThrow('WORKER_MODE invalide.');
    process.env.WORKER_MODE = 'both';
  });
});
