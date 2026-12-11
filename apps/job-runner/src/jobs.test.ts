import type { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { DocumentType, PublishedEvent } from '@checkoff/contracts';
import type { ClosingJob } from '@checkoff/infra';
import { closingQueueName, eventsChannel, queuePrefix, redisConnection } from '@checkoff/infra';
import { configureReceipt, ReceiptModule } from '@checkoff/receipt';
import { mailpitUrl, resetDatabase, resetRedis, testEnvironment } from '@checkoff/testing';

import { JobsModule, selectedQueues, workerMode } from './jobs.js';

let db: pg.Pool;
let receipt: NestExpressApplication;
let app: INestApplicationContext | undefined;
let subscriber: Redis;
/** Évènements temps réel publiés par le job runner pendant les tests. */
const published: PublishedEvent[] = [];

/** Prépare une vente payée, associée à une carte, avec une demande d'envoi en attente. */
async function paidSaleWithDelivery(
  email: string,
  type: DocumentType = 'ticket',
  recipientEmail?: string,
): Promise<{ cardId: string; cashierId: string; deliveryId: string; saleId: string }> {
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
  if (type === 'invoice') {
    await db.query('INSERT INTO invoices (sale_id, name, address) VALUES ($1, $2, $3)', [
      sale?.id,
      'Camille Martin',
      '1 rue de la Paix',
    ]);
  }

  const {
    rows: [delivery],
  } = await db.query<{ id: string }>(
    'INSERT INTO deliveries (sale_id, type, recipient_email) VALUES ($1, $2, $3) RETURNING id',
    [sale?.id, type, recipientEmail ?? null],
  );
  if (!account || !card || !sale || !delivery) throw new Error('Données de test manquantes.');
  return { cardId: card.id, cashierId: account.id, deliveryId: delivery.id, saleId: sale.id };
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

async function waitForEvent(saleId: string): Promise<PublishedEvent> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const found = published.find(
      ({ event }) => event.type === 'delivery' && event.saleId === saleId,
    );
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Aucun évènement temps réel pour la vente ${saleId}.`);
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
  Object.assign(process.env, testEnvironment, {
    CLOSING_REPORT_TO: 'direction@example.test',
    DISPATCH_INTERVAL_MS: '100',
    STORE_TIME_ZONE: 'Europe/Paris',
    WORKER_MODE: 'both',
  });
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
    '011-closing-reports',
    '012-register-closings',
    '013-loyalty-cards',
    '014-weighed-articles',
    '015-account-management',
    '016-store-roles',
    '017-loyalty-billing-address',
  ]) {
    await db.query(
      await readFile(new URL(`../../../infra/db/${migration}.sql`, import.meta.url), 'utf8'),
    );
  }
  await resetRedis(8);
  subscriber = new Redis(redisConnection());
  subscriber.on('message', (_channel: string, message: string) => {
    published.push(JSON.parse(message) as PublishedEvent);
  });
  await subscriber.subscribe(eventsChannel);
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
  subscriber.disconnect();
  await receipt.close();
  await db.end();
});

describe('job runner', () => {
  it('publie la demande et fait envoyer le PDF une seule fois par le service receipt', async () => {
    const { cashierId, deliveryId, saleId } = await paidSaleWithDelivery('client@example.test');
    const sent = await waitForStatus(deliveryId, 'sent');
    expect(sent).toMatchObject({ attempts: 1, lastError: null });
    expect(sent.workerInstance).toBeTruthy();
    // La caisse du vendeur est prévenue en temps réel, une fois l'état enregistré.
    expect(await waitForEvent(saleId)).toMatchObject({
      cashierId,
      event: {
        delivery: { id: deliveryId, status: 'sent' },
        documentType: 'ticket',
        type: 'delivery',
      },
    });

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

  it('envoie le PDF de la facture à l’adresse confirmée même si la carte a changé', async () => {
    const email = 'facture-fidelite@example.test';
    const { deliveryId } = await paidSaleWithDelivery(
      'adresse-modifiee@example.test',
      'invoice',
      email,
    );
    await waitForStatus(deliveryId, 'sent');

    const response = await fetch(
      `${mailpitUrl}/api/v1/search?query=${encodeURIComponent('to:' + email)}`,
    );
    const { messages } = (await response.json()) as {
      messages: { Attachments: number; Subject: string }[];
    };
    expect(messages).toMatchObject([{ Attachments: 1, Subject: 'Votre facture' }]);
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

/** Vente payée à un instant donné, avec ses lignes, pour les rapports de clôture. */
async function paidSaleAt(
  paidAt: string,
  method: 'card' | 'cash',
  lines: { price: number; quantity: number; vat: number }[],
  cashierId?: string,
): Promise<string> {
  const created = cashierId
    ? undefined
    : await db.query<{ id: string }>(
        `INSERT INTO accounts (username, role, salt, password_hash)
         VALUES ('cloture-' || gen_random_uuid(), 'cashier', '\\x00', '\\x00') RETURNING id`,
      );
  const cashier = cashierId ?? created?.rows[0]?.id;
  if (!cashier) throw new Error('Caissier de test manquant.');
  const {
    rows: [sale],
  } = await db.query<{ id: string }>(
    `INSERT INTO sales (cashier_id, paid_at, payment) VALUES ($1, $2::timestamptz,
       jsonb_build_object('method', $3::text, 'amountCents', 0, 'tenderedCents', 0,
         'changeCents', 0, 'reference', null, 'processedAt', $2::text))
     RETURNING id`,
    [cashier, paidAt, method],
  );
  for (const [index, line] of lines.entries()) {
    await db.query(
      `INSERT INTO sale_lines (sale_id, gencod, name, brand, category, unit_price_cents, vat_rate_bps, quantity)
       VALUES ($1, $2, 'Article', 'Marque', 'Rayon', $3, $4, $5)`,
      [sale?.id, String(3_760_000_000_000 + index), line.price, line.vat, line.quantity],
    );
  }
  return cashier;
}

async function waitForReport(businessDate: string): Promise<Record<string, unknown>> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const {
      rows: [row],
    } = await db.query<Record<string, unknown>>(
      `SELECT sales_count AS "salesCount", item_count AS "itemCount", total_cents AS "totalCents",
         vat_cents AS "vatCents", vat_breakdown AS "vatBreakdown", by_method AS "byMethod",
         sent_at AS "sentAt" FROM closing_reports WHERE business_date=$1`,
      [businessDate],
    );
    if (row?.sentAt) return row;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Le rapport du ${businessDate} n’a pas été envoyé.`);
}

describe('rapports de clôture', () => {
  it('calcule la journée du magasin, enregistre le rapport et l’envoie à la direction', async () => {
    // Journée du 10 mars 2026 à Paris (UTC+1) : de 23:00 UTC la veille à 23:00 UTC le jour même.
    await paidSaleAt('2026-03-09T23:30:00Z', 'cash', [{ price: 240, quantity: 2, vat: 550 }]);
    await paidSaleAt('2026-03-10T18:00:00Z', 'card', [
      { price: 390, quantity: 1, vat: 550 },
      { price: 1200, quantity: 1, vat: 2000 },
    ]);
    await paidSaleAt('2026-03-10T23:30:00Z', 'card', [{ price: 999, quantity: 1, vat: 2000 }]);

    const queue = new Queue<ClosingJob>(closingQueueName, {
      connection: redisConnection(),
      prefix: queuePrefix,
    });
    try {
      await queue.add('closing-report', { businessDate: '2026-03-10' });
      const report = await waitForReport('2026-03-10');
      expect(report).toMatchObject({
        byMethod: { card: 1590, cash: 480 },
        itemCount: 4,
        salesCount: 2,
        totalCents: 2070,
        // TVA arrondie au centime par ligne : 25 + 20 à 5,5 %, puis 200 à 20 %.
        vatBreakdown: [
          { amountCents: 45, rateBps: 550 },
          { amountCents: 200, rateBps: 2000 },
        ],
        vatCents: 245,
      });

      // Le planificateur quotidien n'existe qu'une fois, même avec plusieurs instances.
      const second = await NestFactory.createApplicationContext(JobsModule, { logger: false });
      await second.close();
      const schedulers = await queue.getJobSchedulers();
      expect(schedulers).toMatchObject([
        { key: 'daily-closing', pattern: '0 22 * * *', tz: 'Europe/Paris' },
      ]);
    } finally {
      await queue.close();
    }

    const search = await fetch(
      `${mailpitUrl}/api/v1/search?query=${encodeURIComponent('to:direction@example.test')}`,
    );
    const { messages } = (await search.json()) as {
      messages: { Attachments: number; Subject: string }[];
    };
    expect(messages[0]).toMatchObject({
      Attachments: 1,
      Subject: 'Clôture de caisse du mardi 10 mars 2026',
    });
  });
});

describe('clôture d’une caisse', () => {
  it('calcule les ventes du caissier sur la période de sa caisse et envoie le rapport', async () => {
    const cashier = await paidSaleAt('2026-03-10T09:00:00Z', 'cash', [
      { price: 240, quantity: 2, vat: 550 },
    ]);
    await paidSaleAt(
      '2026-03-10T16:00:00Z',
      'card',
      [{ price: 1200, quantity: 1, vat: 2000 }],
      cashier,
    );
    // Hors période : avant l'ouverture de la caisse, ou vendue par un autre caissier.
    await paidSaleAt(
      '2026-03-10T07:00:00Z',
      'cash',
      [{ price: 999, quantity: 1, vat: 2000 }],
      cashier,
    );
    await paidSaleAt('2026-03-10T12:00:00Z', 'card', [{ price: 390, quantity: 1, vat: 550 }]);
    const {
      rows: [closing],
    } = await db.query<{ id: string }>(
      `INSERT INTO register_closings (cashier_id, cashier_username, opened_at, closed_at)
       VALUES ($1, 'marie', '2026-03-10T08:00:00Z', '2026-03-10T17:00:00Z') RETURNING id`,
      [cashier],
    );
    if (!closing) throw new Error('Clôture de test manquante.');

    const queue = new Queue<ClosingJob>(closingQueueName, {
      connection: redisConnection(),
      prefix: queuePrefix,
    });
    try {
      await queue.add('register-closing', { registerClosingId: closing.id });
      let row: Record<string, unknown> | undefined;
      for (let attempt = 0; attempt < 100 && !row?.sentAt; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        ({
          rows: [row],
        } = await db.query<Record<string, unknown>>(
          `SELECT sales_count AS "salesCount", item_count AS "itemCount", total_cents AS "totalCents",
             vat_cents AS "vatCents", by_method AS "byMethod", sent_at AS "sentAt"
           FROM register_closings WHERE id=$1`,
          [closing.id],
        ));
      }
      expect(row).toMatchObject({
        byMethod: { card: 1200, cash: 480 },
        itemCount: 3,
        salesCount: 2,
        totalCents: 1680,
        vatCents: 225,
      });
      expect(row?.sentAt).toBeInstanceOf(Date);
    } finally {
      await queue.close();
    }

    const search = await fetch(
      `${mailpitUrl}/api/v1/search?query=${encodeURIComponent('subject:"caisse de marie"')}`,
    );
    const { messages } = (await search.json()) as {
      messages: { Attachments: number; MessageID: string; Subject: string }[];
    };
    expect(messages[0]).toMatchObject({
      Attachments: 1,
      MessageID: `register-${closing.id}@checkoff.local`,
      Subject: 'Clôture de la caisse de marie du mardi 10 mars 2026',
    });
  });
});

describe('configuration du job runner', () => {
  it('refuse un mode de travail inconnu', async () => {
    process.env.WORKER_MODE = 'tout';
    await expect(
      NestFactory.createApplicationContext(JobsModule, { logger: false }),
    ).rejects.toThrow('WORKER_MODE invalide.');
    process.env.WORKER_MODE = 'both';
    expect(workerMode('dispatch')).toBe('dispatch');
  });

  it('sélectionne les files de l’instance avec JOB_QUEUES', async () => {
    expect(selectedQueues()).toEqual(['receipt-email', 'closing-report']);
    expect(selectedQueues(' closing-report , closing-report ')).toEqual(['closing-report']);
    expect(() => selectedQueues('receipt-email,exports')).toThrow('JOB_QUEUES invalide : exports.');
    expect(() => selectedQueues(' , ')).toThrow('JOB_QUEUES invalide : (vide).');

    // Une instance limitée aux envois n'a pas besoin du destinataire des rapports.
    process.env.JOB_QUEUES = 'receipt-email';
    delete process.env.CLOSING_REPORT_TO;
    try {
      const deliveries = await NestFactory.createApplicationContext(JobsModule, { logger: false });
      await deliveries.close();
    } finally {
      delete process.env.JOB_QUEUES;
      process.env.CLOSING_REPORT_TO = 'direction@example.test';
    }
  });
});
