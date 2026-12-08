import 'reflect-metadata';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { TestService } from '@checkoff/service/testing';
import { errorCode, startTestService } from '@checkoff/service/testing';
import { resetDatabase, testEnvironment } from '@checkoff/testing';

import { PaymentModule } from './payment.js';

interface Attempt {
  accepted: boolean;
  changeCents: number;
  id: string;
  reference: string;
}

let payment: TestService;
let db: pg.Pool;

/** Une vente existe côté caisse : payment_attempts la référence par clé étrangère. */
async function newSale(): Promise<string> {
  const {
    rows: [sale],
  } = await db.query<{ id: string }>(
    `INSERT INTO sales (cashier_id) SELECT id FROM accounts LIMIT 1 RETURNING id`,
  );
  if (!sale) throw new Error('Vente non créée.');
  return sale.id;
}

function pay(saleId: string, tenderedCents: number, amountCents = 780) {
  return payment.request('/internal/payments', {
    body: { amountCents, saleId, tenderedCents },
    method: 'POST',
  });
}

beforeAll(async () => {
  Object.assign(process.env, testEnvironment);
  db = new pg.Pool({ connectionString: await resetDatabase('payment'), max: 2 });
  await db.query(
    `INSERT INTO accounts (username, role, salt, password_hash)
     VALUES ('caisse', 'cashier', '\\x00', '\\x00')`,
  );
  payment = await startTestService(PaymentModule);
});

afterAll(async () => {
  await payment.close();
  await db.end();
});

describe('service payment', () => {
  it('autorise une carte et rejoue la même réponse pour la même vente', async () => {
    expect((await payment.request('/health', { token: null })).status).toBe(200);
    const saleId = await newSale();
    const first = (await (await pay(saleId, 780)).json()) as Attempt;
    expect(first).toMatchObject({
      accepted: true,
      amountCents: 780,
      changeCents: 0,
      method: 'card',
    });
    expect(first.reference).toMatch(/^PAY-[\dA-F]{12}$/u);
    const replay = (await (await pay(saleId, 780)).json()) as Attempt;
    expect(replay).toEqual(first);
    expect(await errorCode(await pay(saleId, 900, 900))).toBe('payment_attempt_conflict');
    expect(await errorCode(await pay(saleId, 780, 900))).toBe('payment_attempt_conflict');
  });

  it('ne traite pas les espèces, réglées par la caisse', async () => {
    const cash = await payment.request('/internal/payments', {
      body: { amountCents: 780, method: 'cash', saleId: await newSale(), tenderedCents: 1000 },
      method: 'POST',
    });
    expect(await errorCode(cash)).toBe('invalid_input');
  });

  it('enregistre un refus sans bloquer une nouvelle tentative', async () => {
    const saleId = await newSale();
    const declined = (await (await pay(saleId, 500)).json()) as Attempt;
    expect(declined).toMatchObject({ accepted: false, changeCents: 0 });
    const accepted = (await (await pay(saleId, 780)).json()) as Attempt;
    expect(accepted.accepted).toBe(true);
    expect(accepted.id).not.toBe(declined.id);
  });

  it('annule le paiement accepté d’une vente, ce qui permet de payer à nouveau la vente', async () => {
    const saleId = await newSale();
    const voidSale = () =>
      payment.request(`/internal/payments/sales/${saleId}/void`, { method: 'POST' });
    // Sans paiement accepté, l'annulation ne fait rien.
    expect((await voidSale()).status).toBe(204);
    const first = (await (await pay(saleId, 780)).json()) as Attempt;
    expect((await voidSale()).status).toBe(204);
    expect((await voidSale()).status).toBe(204);
    const second = (await (await pay(saleId, 780)).json()) as Attempt;
    expect(second).toMatchObject({ accepted: true, changeCents: 0 });
    expect(second.reference).not.toBe(first.reference);
    expect(second.id).not.toBe(first.id);
    const { rows } = await db.query<{ voided: boolean }>(
      'SELECT voided_at IS NOT NULL AS voided FROM payment_attempts WHERE sale_id=$1 ORDER BY processed_at',
      [saleId],
    );
    expect(rows.map(({ voided }) => voided)).toEqual([true, false]);
  });

  it('refuse une demande invalide ou sans secret interne', async () => {
    const invalid = await payment.request('/internal/payments', {
      body: { tenderedCents: -1 },
      method: 'POST',
    });
    expect(await errorCode(invalid)).toBe('invalid_input');
    const anonymous = await payment.request('/internal/payments', { method: 'POST', token: null });
    expect(await errorCode(anonymous)).toBe('internal_auth_required');
  });
});
