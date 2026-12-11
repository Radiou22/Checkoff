import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Receipt } from '@checkoff/contracts';
import { calculate } from '@checkoff/contracts';
import { internalToken, mailpitUrl, testEnvironment } from '@checkoff/testing';

import { lineQuantity, ticketTimestamp } from './formatting.js';
import { configureReceipt, ReceiptModule, smtpTransport } from './receipt.js';

const saleId = '6e17c002-fd9d-4271-8204-a19aad5813bc';
const paidAt = '2026-12-07T10:00:00.000Z';
let app: NestExpressApplication;
let url: string;

function ticket(lineCount = 2, method: 'card' | 'cash' = 'cash'): Receipt {
  const priced = calculate(
    Array.from({ length: lineCount }, (_, index) => ({
      brand: 'Verger',
      category: 'Fruits',
      gencod: String(3_760_123_456_000 + index),
      name: `Article ${index}`,
      quantity: 1,
      unitPriceCents: 240,
      vatRateBps: index % 2 ? 2000 : 550,
    })),
  );
  return {
    invoice: null,
    sale: {
      ...priced,
      cashierId: 'de305d54-75b4-431b-adb2-eb6b9e546014',
      createdAt: paidAt,
      id: saleId,
      loyaltyCode: null,
      paidAt,
      payment: {
        amountCents: priced.totals.totalCents,
        changeCents: method === 'cash' ? 20 : 0,
        method,
        processedAt: paidAt,
        reference: method === 'card' ? 'PAY-0123456789AB' : null,
        tenderedCents: priced.totals.totalCents + (method === 'cash' ? 20 : 0),
      },
      pendingPayment: null,
      status: 'paid',
    },
    seller: { address: '1 place du Marché', name: 'Checkoff', taxId: 'FR00123456789' },
    type: 'ticket',
  };
}

function render(body: unknown, token = internalToken) {
  return fetch(`${url}/internal/receipt`, {
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', 'x-checkoff-internal': token },
    method: 'POST',
  });
}

/** Hauteur de la première page du PDF rendu, en points. */
async function pageHeight(receipt: Receipt): Promise<number> {
  const pdf = Buffer.from(await (await render(receipt)).arrayBuffer()).toString('latin1');
  return Number(/\/MediaBox \[0 0 [\d.]+ ([\d.]+)\]/u.exec(pdf)?.[1]);
}

beforeAll(async () => {
  Object.assign(process.env, testEnvironment);
  app = await NestFactory.create<NestExpressApplication>(ReceiptModule, {
    bodyParser: false,
    logger: false,
  });
  configureReceipt(app);
  await app.listen(0, '127.0.0.1');
  url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
});

afterAll(async () => {
  await app.close();
});

describe('microservice receipt', () => {
  it('affiche l’heure locale du ticket en hiver et en été', () => {
    expect(ticketTimestamp('2026-01-15T23:30:00.000Z')).toBe('16/01/2026 00:30');
    expect(ticketTimestamp('2026-07-14T12:15:00.000Z')).toBe('14/07/2026 14:15');
  });

  it('se signale disponible', async () => {
    const response = await fetch(`${url}/health`);
    expect(await response.json()).toMatchObject({ service: 'receipt', status: 'ok' });
  });

  it('rend un ticket PDF à partir de l’instantané de vente', async () => {
    const response = await render(ticket());
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('content-disposition')).toContain(`ticket-${saleId}.pdf`);
    const pdf = Buffer.from(await response.arrayBuffer()).toString('latin1');
    expect(pdf).toMatch(/^%PDF-/u);
    expect(pdf).toMatch(/\/MediaBox \[0 0 226\.\d+ \d+\.\d+\]/u);
    expect(pdf.match(/\/Type \/Page\b/gu)).toHaveLength(1);
  });

  it('rend le PDF d’une carte de fidélité et valide son code-barres', async () => {
    const card = { code: '98012345678901234567', firstName: 'Camille', lastName: 'Martin' };
    const generate = (code: string) =>
      fetch(`${url}/internal/loyalty-card`, {
        body: JSON.stringify({ ...card, code }),
        headers: { 'content-type': 'application/json', 'x-checkoff-internal': internalToken },
        method: 'POST',
      });

    const response = await generate(card.code);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');

    const pdf = Buffer.from(await response.arrayBuffer()).toString('latin1');
    expect(pdf).toMatch(/^%PDF-/u);
    expect(pdf.match(/\/Type \/Page\b/gu)).toHaveLength(1);
    expect((await generate('3760123456789')).status).toBe(400);
  });

  it('pagine un long ticket en conservant la largeur du rouleau', async () => {
    const response = await render(ticket(80));
    expect(response.status).toBe(200);
    const pdf = Buffer.from(await response.arrayBuffer()).toString('latin1');
    const pages = pdf.match(/\/Type \/Page\b/gu) ?? [];
    expect(pages.length).toBeGreaterThan(1);
    expect(pdf.match(/\/MediaBox \[0 0 226\.\d+ /gu)).toHaveLength(pages.length);
  });

  it('imprime la référence de paiement sur une seule ligne', async () => {
    const card = ticket(1, 'card');
    // Référence la plus large possible : D est le caractère hexadécimal le plus large en Helvetica.
    if (card.sale.payment) card.sale.payment.reference = 'PAY-DDDDDDDDDDDD';

    // Carte (montant + référence) et espèces (reçu + monnaie) ajoutent chacune deux lignes.
    expect(await pageHeight(card)).toBe(await pageHeight(ticket(1, 'cash')));
  });

  it('intègre le logo de la fiche magasin dans un ticket payé par carte', async () => {
    const paid = ticket(1, 'card');
    paid.seller.logo =
      'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAD0lEQVR4nGNQwgEYhpYEAPdPGYFVR+BaAAAAAElFTkSuQmCC';

    const response = await render(paid);
    expect(response.status).toBe(200);
    const pdf = Buffer.from(await response.arrayBuffer()).toString('latin1');
    expect(pdf).toMatch(/\/Subtype \/Image/u);
  });

  it('pagine une longue facture payée par carte', async () => {
    const long = ticket(60, 'card');
    const invoice: Receipt = {
      ...long,
      invoice: {
        address: '2 rue des Clients',
        issuedAt: paidAt,
        name: 'Client',
        number: 7,
        saleId,
      },
      seller: { address: '', name: 'Checkoff', taxId: '' },
      type: 'invoice',
    };
    const response = await render(invoice);
    expect(response.status).toBe(200);
    const pdf = Buffer.from(await response.arrayBuffer()).toString('latin1');
    expect(pdf.match(/\/Type \/Page\b/g)?.length).toBeGreaterThan(1);
  });

  it('calcule et imprime une pesée au kilo', async () => {
    const apples = {
      brand: 'Vrac',
      category: 'Fruits',
      gencod: '2000000000015',
      name: 'Pommes Gala',
      soldByWeight: true,
      unitPriceCents: 399,
      vatRateBps: 550,
    };
    const priced = calculate([
      { ...apples, quantity: 742 },
      {
        brand: 'Verger',
        category: 'Fruits',
        gencod: '3760123456000',
        name: 'Article 0',
        quantity: 2,
        unitPriceCents: 240,
        vatRateBps: 550,
      },
    ]);

    // 0,742 kg × 3,99 € = 2,96058 € : arrondi au centime ; une pesée compte pour un article.
    expect(priced.lines[0]?.totalCents).toBe(296);
    expect(priced.totals.totalCents).toBe(296 + 480);
    expect(priced.totals.itemCount).toBe(3);
    expect(lineQuantity({ ...apples, quantity: 742 })).toBe('0,742 kg × 3,99 EUR/kg');
    expect(lineQuantity({ quantity: 2, unitPriceCents: 240 })).toBe('2 × 2,40 EUR');

    const weighed = ticket(1);
    weighed.sale = { ...weighed.sale, ...priced };
    for (const type of ['ticket', 'invoice'] as const) {
      const response = await render({
        ...weighed,
        invoice:
          type === 'invoice'
            ? { address: '2 rue des Clients', issuedAt: paidAt, name: 'Client', number: 8, saleId }
            : null,
        type,
      });
      expect(response.status).toBe(200);
    }
  });

  it('refuse un appel sans le jeton interne', async () => {
    expect((await render(ticket(), 'mauvais-jeton')).status).toBe(401);
    expect((await render(ticket(), internalToken.replace('x', 'y'))).status).toBe(401);
  });

  it('refuse une vente non payée, une facture d’une autre vente ou un corps invalide', async () => {
    const unpaid = ticket();
    unpaid.sale.paidAt = null;
    unpaid.sale.payment = null;
    const mismatch: Receipt = {
      ...ticket(),
      invoice: {
        address: 'x',
        issuedAt: paidAt,
        name: 'Client',
        number: 1,
        saleId: 'de305d54-75b4-431b-adb2-eb6b9e546014',
      },
      type: 'invoice',
    };
    for (const body of [unpaid, mismatch, { type: 'ticket' }]) {
      expect((await render(body)).status).toBe(400);
    }
  });
});

function email(body: unknown, token = internalToken) {
  return fetch(`${url}/internal/receipt/email`, {
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', 'x-checkoff-internal': token },
    method: 'POST',
  });
}

function escpos(body: unknown, token = internalToken) {
  return fetch(`${url}/internal/receipt/escpos`, {
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', 'x-checkoff-internal': token },
    method: 'POST',
  });
}

/** Enveloppe du ticket ESC/POS : un ticket original. */
const body = (receipt: unknown) => ({ duplicate: false, receipt });

describe('ticket pour l’imprimante thermique', () => {
  it('rend le ticket ESC/POS d’une vente payée', async () => {
    const response = await escpos({ duplicate: false, receipt: ticket() });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/octet-stream');
    const bytes = [...new Uint8Array(await response.arrayBuffer())];
    expect(bytes.slice(0, 2)).toEqual([0x1b, 0x40]);
    expect(bytes.slice(-4)).toEqual([0x1d, 0x56, 66, 4]);
  });

  it('refuse une facture, une vente non payée, un corps sans enveloppe ou un appel sans jeton', async () => {
    const paid = ticket();
    expect((await escpos(body({ ...paid, type: 'invoice' }))).status).toBe(400);
    expect((await escpos(body({ ...paid, sale: { ...paid.sale, paidAt: null } }))).status).toBe(
      400,
    );
    expect((await escpos(paid)).status).toBe(400);
    expect((await escpos(body(paid), 'x'.repeat(40))).status).toBe(401);
  });
});

describe('envoi des justificatifs par mail', () => {
  it('rend le PDF et l’envoie au client avec un Message-ID stable', async () => {
    const response = await email({
      messageId: '<receipt-test-1@checkoff.local>',
      receipt: ticket(),
      to: 'receipt@example.test',
    });
    expect(await response.json()).toEqual({ accepted: true });
    const search = await fetch(
      `${mailpitUrl}/api/v1/search?query=${encodeURIComponent('to:receipt@example.test')}`,
    );
    const { messages } = (await search.json()) as {
      messages: { Attachments: number; MessageID: string; Subject: string }[];
    };
    expect(messages[0]).toMatchObject({
      Attachments: 1,
      MessageID: 'receipt-test-1@checkoff.local',
      Subject: 'Votre ticket de caisse',
    });
  });

  it('refuse un envoi sans jeton, invalide ou que le serveur SMTP rejette', async () => {
    const body = {
      messageId: '<receipt-test-2@checkoff.local>',
      receipt: ticket(),
      to: 'x@example.test',
    };
    expect((await email(body, 'mauvais-jeton')).status).toBe(401);
    expect((await email({ ...body, to: 'pas-une-adresse' })).status).toBe(400);

    process.env.SMTP_URL = 'smtp://127.0.0.1:9';
    const unreachable = await NestFactory.create<NestExpressApplication>(ReceiptModule, {
      bodyParser: false,
      logger: false,
    });
    configureReceipt(unreachable);
    await unreachable.listen(0, '127.0.0.1');
    process.env.SMTP_URL = testEnvironment.SMTP_URL;
    try {
      const port = (unreachable.getHttpServer().address() as AddressInfo).port;
      const rejected = await fetch(`http://127.0.0.1:${port}/internal/receipt/email`, {
        body: JSON.stringify(body),
        headers: { 'content-type': 'application/json', 'x-checkoff-internal': internalToken },
        method: 'POST',
      });
      expect(rejected.status).toBe(502);
    } finally {
      await unreachable.close();
    }
  });

  it('envoie le rapport de clôture d’une journée à la direction', async () => {
    const report = {
      businessDate: '2026-12-07',
      byMethod: { card: 480, cash: 390 },
      generatedAt: '2026-12-07T21:00:00.000Z',
      itemCount: 3,
      netCents: 825,
      salesCount: 2,
      sentAt: null,
      totalCents: 870,
      vatBreakdown: [{ amountCents: 45, rateBps: 550 }],
      vatCents: 45,
    };
    const send = (body: unknown, token = internalToken) =>
      fetch(`${url}/internal/reports/closing/email`, {
        body: JSON.stringify(body),
        headers: { 'content-type': 'application/json', 'x-checkoff-internal': token },
        method: 'POST',
      });
    const body = {
      messageId: '<closing-2026-12-07@checkoff.local>',
      report,
      storeName: 'Checkoff test',
      to: 'direction@example.test',
    };
    expect((await send(body, 'mauvais-jeton')).status).toBe(401);
    expect(
      (await send({ ...body, report: { ...report, businessDate: '07/12/2026' } })).status,
    ).toBe(400);
    expect(await (await send(body)).json()).toEqual({ accepted: true });
    const search = await fetch(
      `${mailpitUrl}/api/v1/search?query=${encodeURIComponent('to:direction@example.test')}`,
    );
    const { messages } = (await search.json()) as {
      messages: { Attachments: number; MessageID: string; Subject: string }[];
    };
    expect(messages[0]).toMatchObject({
      Attachments: 1,
      MessageID: 'closing-2026-12-07@checkoff.local',
      Subject: 'Clôture de caisse du lundi 7 décembre 2026',
    });
  });

  it('envoie le rapport d’une caisse clôturée à la direction', async () => {
    const report = {
      byMethod: { card: 1200, cash: 480 },
      cashier: 'marie',
      closedAt: '2026-12-07T17:30:00.000Z',
      generatedAt: '2026-12-07T17:30:01.000Z',
      id: '9b2f5c1e-3c64-4f4e-9a55-0d6f3f1c2a10',
      itemCount: 3,
      netCents: 1455,
      openedAt: '2026-12-07T08:00:00.000Z',
      salesCount: 2,
      sentAt: null,
      totalCents: 1680,
      vatBreakdown: [
        { amountCents: 25, rateBps: 550 },
        { amountCents: 200, rateBps: 2000 },
      ],
      vatCents: 225,
    };
    const send = (body: unknown, token = internalToken) =>
      fetch(`${url}/internal/reports/register/email`, {
        body: JSON.stringify(body),
        headers: { 'content-type': 'application/json', 'x-checkoff-internal': token },
        method: 'POST',
      });
    const body = {
      messageId: `<register-${report.id}@checkoff.local>`,
      report,
      storeName: 'Checkoff test',
      to: 'direction@example.test',
    };
    expect((await send(body, 'mauvais-jeton')).status).toBe(401);
    expect((await send({ ...body, report: { ...report, cashier: '' } })).status).toBe(400);
    expect(await (await send(body)).json()).toEqual({ accepted: true });
    const query = encodeURIComponent(`message-id:register-${report.id}@checkoff.local`);
    const search = await fetch(`${mailpitUrl}/api/v1/search?query=${query}`);
    const { messages } = (await search.json()) as {
      messages: { Attachments: number; Subject: string }[];
    };
    expect(messages[0]).toMatchObject({
      Attachments: 1,
      Subject: 'Clôture de la caisse de marie du lundi 7 décembre 2026',
    });
  });

  it('refuse un serveur de messagerie qui n’utilise pas SMTP', () => {
    process.env.SMTP_URL = 'http://mail.example.test';
    expect(() => smtpTransport()).toThrow('SMTP_URL doit utiliser smtp ou smtps.');
    process.env.SMTP_URL = 'smtps://utilisateur:secret@mail.example.test';
    expect(smtpTransport().options).toMatchObject({ port: 465, secure: true });
    process.env.SMTP_URL = testEnvironment.SMTP_URL;
  });
});
