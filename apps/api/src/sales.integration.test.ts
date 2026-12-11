import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Delivery, Sale } from '@checkoff/contracts';
import { loyaltyBarcode, loyaltyCard, loyaltyResult, page, stock } from '@checkoff/contracts';
import { Database } from '@checkoff/infra';

import type { TestApi } from './testing.js';
import { errorCode, startApi } from './testing.js';

const apples = '3760123456789';
const bread = '3760123456796';
const milk = '3760123456802';
let api: TestApi;
let admin: string;
let cashier: string;

async function newSale(token = cashier): Promise<Sale> {
  const response = await api.request('/api/checkouts', { method: 'POST', token });
  expect(response.status).toBe(201);
  return (await response.json()) as Sale;
}

function createCard(email: string, token = cashier) {
  return api.request('/api/loyalty-cards', {
    body: { email, firstName: 'Camille', lastName: 'Martin' },
    method: 'POST',
    token,
  });
}

async function cardCode(email: string): Promise<string> {
  const response = await createCard(email);
  expect(response.status).toBe(201);
  return loyaltyResult.parse(await response.json()).code;
}

async function setLine(sale: Sale, gencod: string, quantity: number, token = cashier) {
  return api.request(`/api/checkouts/${sale.id}/lines/${gencod}`, {
    body: { quantity },
    method: 'PUT',
    token,
  });
}

async function pay(sale: Sale, tenderedCents: number, method = 'cash', token = cashier) {
  return api.request(`/api/checkouts/${sale.id}/finalize`, {
    body: { method, tenderedCents },
    method: 'POST',
    token,
  });
}

/** Le service stock enregistre la sortie de la vente, mais sa réponse n'arrive jamais à la caisse. */
const realFetch = globalThis.fetch;

function loseStockExit(sale: Sale): void {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const response = await realFetch(input, init);
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes(`/internal/exits/${sale.id}`)) throw new TypeError('fetch failed');
    return response;
  });
}

async function acceptedPayments(saleId: string) {
  const db = new Database();
  try {
    const { rows } = await db.pool.query<{ reference: string; voided: boolean }>(
      `SELECT reference, voided_at IS NOT NULL AS voided FROM payment_attempts
       WHERE sale_id=$1 AND accepted`,
      [saleId],
    );
    return rows;
  } finally {
    await db.onApplicationShutdown();
  }
}

async function setStock(gencod: string, onHand: number): Promise<void> {
  const path = `/api/stock/${gencod}`;
  const current = await api.request(path, { token: admin });
  const { onHand: expectedOnHand } = stock.parse(await current.json());
  const saved = await api.request(path, {
    body: { expectedOnHand, onHand },
    method: 'PUT',
    token: admin,
  });
  expect(saved.status).toBe(200);
}

beforeAll(async () => {
  api = await startApi('sales', 3);
  admin = await api.login();
  await api.request('/api/users', {
    body: { password: 'caissier-password', username: 'caissier' },
    method: 'POST',
    token: admin,
  });
  cashier = await api.login('caissier', 'caissier-password');
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await api.close();
});

describe('panier', () => {
  it('ajoute, modifie et retire des lignes en recalculant les totaux', async () => {
    const sale = await newSale();
    expect(sale).toMatchObject({ lines: [], status: 'open' });

    await setLine(sale, apples, 2);
    const updated = (await (await setLine(sale, bread, 1)).json()) as Sale;
    expect(updated.totals).toMatchObject({ itemCount: 3, totalCents: 870 });

    const removed = await api.request(`/api/checkouts/${sale.id}/lines/${bread}`, {
      method: 'DELETE',
      token: cashier,
    });
    expect(((await removed.json()) as Sale).totals.totalCents).toBe(480);
    expect(await errorCode(await setLine(sale, '00000000', 1))).toBe('article_not_found');
  });

  it('isole les ventes de chaque caissier mais les montre à l’administrateur', async () => {
    const sale = await newSale(admin);
    const hidden = await api.request(`/api/checkouts/${sale.id}`, { token: cashier });
    expect(await errorCode(hidden)).toBe('checkout_not_found');
    const visible = await api.request(`/api/checkouts/${sale.id}`, { token: admin });
    expect(visible.status).toBe(200);

    const mine = (await (await api.request('/api/checkouts', { token: cashier })).json()) as {
      items: { cashierId: string }[];
    };
    const all = (await (await api.request('/api/checkouts', { token: admin })).json()) as {
      items: unknown[];
    };
    expect(all.items.length).toBeGreaterThan(mine.items.length);
    expect(new Set(mine.items.map((item) => item.cashierId)).size).toBe(1);
  });

  it('génère la carte et son PDF pour un caissier, avec un e-mail unique', async () => {
    const email = 'fidele@example.test';
    const responses = await Promise.all([
      createCard(email),
      createCard(email.toUpperCase(), admin),
    ]);
    expect(responses.map(({ status }) => status).sort((left, right) => left - right)).toEqual([
      201, 409,
    ]);

    const created = responses.find(({ status }) => status === 201);
    if (!created) throw new Error('Carte non créée.');
    const { code } = loyaltyResult.parse(await created.json());
    expect(loyaltyBarcode.safeParse(code).success).toBe(true);
    const pdf = await api.request(`/api/loyalty-cards/${code}/document`, { token: cashier });
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
    expect(api.pdf.payloads.at(-1)).toEqual({ code, firstName: 'Camille', lastName: 'Martin' });
  });

  it('réserve la liste, la modification et la suppression des cartes aux administrateurs', async () => {
    const code = await cardCode('ancienne-adresse@example.test');
    const cardPath = `/api/loyalty-cards/${code}`;
    const identity = {
      billingAddress: '3 place du Marché, 69002 Lyon',
      email: 'NOUVELLE-ADRESSE@example.test',
      firstName: 'Lou',
      lastName: 'Dupont',
    };
    const patch = (token: string, email = identity.email) =>
      api.request(cardPath, { body: { ...identity, email }, method: 'PATCH', token });

    expect(await errorCode(await api.request('/api/loyalty-cards', { token: cashier }))).toBe(
      'permission_required',
    );
    expect(await errorCode(await patch(cashier))).toBe('permission_required');
    const forbidden = await api.request(cardPath, { method: 'DELETE', token: cashier });
    expect(await errorCode(forbidden)).toBe('permission_required');

    await cardCode('adresse-prise@example.test');
    expect(await errorCode(await patch(admin, 'ADRESSE-PRISE@example.test'))).toBe(
      'loyalty_card_exists',
    );
    const updated = await patch(admin);
    expect(updated.status).toBe(200);
    const card = { ...identity, code, email: identity.email.toLowerCase() };
    expect(await updated.json()).toEqual(card);
    const listed = await api.request('/api/loyalty-cards', { token: admin });
    expect(page(loyaltyCard).parse(await listed.json()).items).toContainEqual(card);

    const removed = await api.request(cardPath, { method: 'DELETE', token: admin });
    expect(removed.status).toBe(204);
    const pdf = await api.request(cardPath + '/document', { token: admin });
    expect(await errorCode(pdf)).toBe('loyalty_card_not_found');
  });

  it('refuse deux cartes sur la même vente et permet de dissocier le client', async () => {
    const first = await cardCode('premiere@example.test');
    const second = await cardCode('seconde@example.test');
    const sale = await newSale();
    const link = (code: null | string) =>
      api.request(`/api/checkouts/${sale.id}/loyalty-card`, {
        body: { code },
        method: 'PUT',
        token: cashier,
      });

    expect(await errorCode(await link('INCONNUE'))).toBe('loyalty_card_not_found');
    const linked = await Promise.all([link(first), link(second)]);
    expect(linked.map(({ status }) => status).sort((left, right) => left - right)).toEqual([
      200, 409,
    ]);
    const accepted = linked.find(({ status }) => status === 200);
    const refused = linked.find(({ status }) => status === 409);
    if (!accepted || !refused) throw new Error('Résultats d’association inattendus.');
    expect(await errorCode(refused)).toBe('loyalty_card_already_linked');

    const current = (await accepted.json()) as Sale;
    expect(current.loyaltyCustomer).toMatchObject({
      billingAddress: null,
      firstName: 'Camille',
      lastName: 'Martin',
    });
    expect(await errorCode(await link(current.loyaltyCode))).toBe('loyalty_card_already_linked');
    const saved = await api.request(`/api/checkouts/${sale.id}`, { token: cashier });
    expect(await saved.json()).toMatchObject({ loyaltyCode: current.loyaltyCode });
    const detached = await link(null);
    expect(await detached.json()).toMatchObject({ loyaltyCode: null, loyaltyCustomer: null });
  });
});

describe('encaissement', () => {
  it('refuse un panier vide et un montant insuffisant sans clôturer la vente', async () => {
    const sale = await newSale();
    expect(await errorCode(await pay(sale, 100))).toBe('empty_checkout');
    await setLine(sale, apples, 1);
    const declined = await pay(sale, 100);
    expect(declined.status).toBe(422);
    expect(await errorCode(declined)).toBe('payment_declined');
    const card = await pay(sale, 300, 'card');
    expect(await errorCode(card)).toBe('payment_declined');
    const after = (await (
      await api.request(`/api/checkouts/${sale.id}`, { token: cashier })
    ).json()) as Sale;
    expect(after.status).toBe('open');
    // Un refus confirmé ne laisse rien en suspens : le panier se modifie de nouveau.
    expect((await setLine(sale, apples, 2)).status).toBe(200);
  });

  it('encaisse en espèces, rend la monnaie, décrémente le stock et rejoue la même réponse', async () => {
    const sale = await newSale();
    await setLine(sale, bread, 2);
    const paid = (await (await pay(sale, 1000)).json()) as Sale;
    // Espèces réglées par la caisse : pas de passage par le service payment, pas de référence.
    expect(paid.payment?.reference).toBeNull();
    expect(paid).toMatchObject({ payment: { changeCents: 220 }, status: 'paid' });

    const replay = (await (await pay(sale, 1000)).json()) as Sale;
    expect(replay.paidAt).toBe(paid.paidAt);
    expect(await errorCode(await pay(sale, 780, 'card'))).toBe('payment_attempt_conflict');

    const stock = (await (await api.request(`/api/stock/${bread}`, { token: admin })).json()) as {
      onHand: number;
    };
    expect(stock.onHand).toBe(28);
    expect(await errorCode(await setLine(sale, apples, 1))).toBe('checkout_locked');
    const metrics = await (await api.request('/metrics')).text();
    expect(metrics).toMatch(/checkoff_sales_paid [1-9]/);
  });

  it('vend un article au poids : prix au kilo, quantité et stock en grammes', async () => {
    const tomatoes = '2000000000022';
    const created = await api.request('/api/articles', {
      body: {
        brand: 'Vrac',
        category: 'Légumes',
        gencod: tomatoes,
        name: 'Tomates grappe',
        soldByWeight: true,
        unitPriceCents: 459,
        vatRateBps: 550,
      },
      method: 'POST',
      token: admin,
    });
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ soldByWeight: true });
    await setStock(tomatoes, 5000);

    const sale = await newSale();
    const weighed = (await (await setLine(sale, tomatoes, 742)).json()) as Sale;
    // 0,742 kg × 4,59 € = 3,40578 € : arrondi au centime, une pesée compte pour un article.
    expect(weighed.lines[0]).toMatchObject({ quantity: 742, soldByWeight: true, totalCents: 341 });
    expect(weighed.totals).toMatchObject({ itemCount: 1, totalCents: 341 });

    await pay(sale, 500);
    const left = stock.parse(
      await (await api.request(`/api/stock/${tomatoes}`, { token: admin })).json(),
    );
    expect(left.onHand).toBe(5000 - 742);

    // Repasser l'article à l'unité ne change pas la vente passée, figée avec son mode de vente.
    const patched = await api.request(`/api/articles/${tomatoes}`, {
      body: { soldByWeight: false },
      method: 'PATCH',
      token: admin,
    });
    expect(await patched.json()).toMatchObject({ soldByWeight: false });
    const paid = (await (
      await api.request(`/api/checkouts/${sale.id}`, { token: cashier })
    ).json()) as Sale;
    expect(paid.lines[0]).toMatchObject({ soldByWeight: true, totalCents: 341 });
  });

  it('ne vend pas plus que le stock disponible', async () => {
    await setStock(apples, 1);
    const sale = await newSale();
    await setLine(sale, apples, 2);
    expect(await errorCode(await pay(sale, 10_000))).toBe('insufficient_stock');
  });

  it('accepte un seul encaissement quand deux caisses vendent le dernier article', async () => {
    await setStock(bread, 1);
    const first = await newSale();
    const second = await newSale();
    await setLine(first, bread, 1);
    await setLine(second, bread, 1);
    const results = await Promise.all([pay(first, 390, 'card'), pay(second, 390, 'card')]);
    expect(
      results.map((response) => response.status).toSorted((left, right) => left - right),
    ).toEqual([200, 409]);

    // Compensation : le paiement accepté de la vente refusée faute de stock est annulé.
    const db = new Database();
    try {
      const { rows } = await db.pool.query<{ accepted: number; voided: number }>(
        `SELECT count(*) FILTER (WHERE voided_at IS NULL)::int AS accepted,
                count(*) FILTER (WHERE voided_at IS NOT NULL)::int AS voided
         FROM payment_attempts WHERE accepted AND sale_id = ANY($1::uuid[])`,
        [[first.id, second.id]],
      );
      expect(rows[0]?.accepted).toBe(1);
      expect(rows[0]?.voided).toBeLessThanOrEqual(1);
    } finally {
      await db.onApplicationShutdown();
    }
  });
});

describe('reprise après une coupure', () => {
  it('garde le paiement quand la réponse du stock se perd, puis termine la vente au rejeu', async () => {
    await setStock(bread, 1);
    const sale = await newSale();
    await setLine(sale, bread, 1);

    loseStockExit(sale);
    const lost = await pay(sale, 390, 'card');
    expect(lost.status).toBe(503);
    expect(await errorCode(lost)).toBe('service_unavailable');
    vi.restoreAllMocks();

    const stock = await api.request(`/api/stock/${bread}`, { token: admin });
    expect(await stock.json()).toMatchObject({ onHand: 0 });
    const open = (await (
      await api.request(`/api/checkouts/${sale.id}`, { token: cashier })
    ).json()) as Sale;
    expect(open.status).toBe('open');

    const resumed = await pay(sale, 390, 'card');
    expect(resumed.status).toBe(200);
    const paid = (await resumed.json()) as Sale;
    expect(paid).toMatchObject({ payment: { method: 'card' }, status: 'paid' });
    expect(paid.payment?.reference).toMatch(/^PAY-[\dA-F]{12}$/u);
    expect(await (await api.request(`/api/stock/${bread}`, { token: admin })).json()).toMatchObject(
      {
        onHand: 0,
      },
    );

    expect(await acceptedPayments(sale.id)).toEqual([
      { reference: paid.payment?.reference, voided: false },
    ]);
  });

  it('refuse de clôturer en espèces une vente dont le débit carte est déjà accepté', async () => {
    await setStock(apples, 5);
    const sale = await newSale();
    await setLine(sale, apples, 2);
    loseStockExit(sale);
    expect((await pay(sale, 480, 'card')).status).toBe(503);
    vi.restoreAllMocks();

    const cash = await pay(sale, 500);
    expect(cash.status).toBe(409);
    expect(await errorCode(cash)).toBe('payment_attempt_conflict');
    expect(await errorCode(await pay(sale, 600, 'card'))).toBe('payment_attempt_conflict');

    const resumed = await pay(sale, 480, 'card');
    expect(resumed.status).toBe(200);
    const paid = (await resumed.json()) as Sale;
    expect(paid.payment).toMatchObject({ method: 'card', tenderedCents: 480 });
    expect(await acceptedPayments(sale.id)).toEqual([
      { reference: paid.payment?.reference, voided: false },
    ]);
  });

  it('annule le débit carte quand le stock manque au rejeu, puis libère la vente', async () => {
    await setStock(apples, 2);
    const sale = await newSale();
    await setLine(sale, apples, 2);
    // La sortie n'atteint jamais le service stock : rien n'est sorti, le résultat reste inconnu.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes(`/internal/exits/${sale.id}`)) throw new TypeError('fetch failed');
      return realFetch(input, init);
    });
    expect((await pay(sale, 480, 'card')).status).toBe(503);
    vi.restoreAllMocks();
    const frozen = (await (
      await api.request(`/api/checkouts/${sale.id}`, { token: cashier })
    ).json()) as Sale;
    expect(frozen.pendingPayment).toEqual({ method: 'card', tenderedCents: 480 });

    // Une autre caisse vend les dernières pommes avant le rejeu.
    const other = await newSale();
    await setLine(other, apples, 2);
    expect((await pay(other, 480)).status).toBe(200);

    const conflict = await pay(sale, 500);
    expect(((await conflict.json()) as { error: { message: string } }).error.message).toBe(
      'Un encaissement par carte de 4,80 € est en cours : relance-le à l’identique pour le terminer.',
    );
    const replay = await pay(sale, 480, 'card');
    expect(await errorCode(replay)).toBe('insufficient_stock');
    expect(await acceptedPayments(sale.id)).toEqual([
      { reference: expect.stringMatching(/^PAY-/u) as unknown, voided: true },
    ]);
    const released = (await (
      await api.request(`/api/checkouts/${sale.id}`, { token: cashier })
    ).json()) as Sale;
    expect(released).toMatchObject({ pendingPayment: null, status: 'open' });
    expect((await setLine(sale, bread, 1)).status).toBe(200);
  });

  it('garde la vente figée si l’annulation du débit échoue', async () => {
    await setStock(apples, 2);
    const sale = await newSale();
    await setLine(sale, apples, 2);
    const failing = (...parts: string[]) =>
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (parts.some((part) => url.includes(part))) throw new TypeError('fetch failed');
        return realFetch(input, init);
      });
    failing(`/internal/exits/${sale.id}`);
    expect((await pay(sale, 480, 'card')).status).toBe(503);
    vi.restoreAllMocks();
    const other = await newSale();
    await setLine(other, apples, 2);
    expect((await pay(other, 480)).status).toBe(200);

    // Le stock manque au rejeu, mais le service payment est injoignable : rien n'est libéré.
    failing(`/internal/payments/sales/${sale.id}/void`);
    expect(await errorCode(await pay(sale, 480, 'card'))).toBe('service_unavailable');
    vi.restoreAllMocks();
    expect(await errorCode(await setLine(sale, bread, 1))).toBe('checkout_in_progress');
    expect(await acceptedPayments(sale.id)).toMatchObject([{ voided: false }]);

    expect(await errorCode(await pay(sale, 480, 'card'))).toBe('insufficient_stock');
    expect(await acceptedPayments(sale.id)).toMatchObject([{ voided: true }]);
    expect((await setLine(sale, bread, 1)).status).toBe(200);
  });

  it('refuse de débiter la carte quand un encaissement en espèces est en suspens', async () => {
    await setStock(apples, 5);
    const sale = await newSale();
    await setLine(sale, apples, 2);
    loseStockExit(sale);
    expect((await pay(sale, 500)).status).toBe(503);
    vi.restoreAllMocks();

    expect(await errorCode(await pay(sale, 480, 'card'))).toBe('payment_attempt_conflict');
    expect(await acceptedPayments(sale.id)).toEqual([]);

    const resumed = await pay(sale, 500);
    expect(resumed.status).toBe(200);
    expect(((await resumed.json()) as Sale).payment).toMatchObject({
      changeCents: 20,
      method: 'cash',
    });
  });

  it('fige le panier pendant la reprise : la vente clôturée correspond au stock sorti', async () => {
    await setStock(apples, 5);
    await setStock(milk, 5);
    const sale = await newSale();
    await setLine(sale, apples, 2);

    loseStockExit(sale);
    expect((await pay(sale, 480, 'card')).status).toBe(503);
    vi.restoreAllMocks();

    // Remplacer les pommes par trois laits au même total est refusé tant que la vente est en suspens.
    const replaced = await setLine(sale, milk, 3);
    expect(replaced.status).toBe(409);
    expect(await errorCode(replaced)).toBe('checkout_in_progress');
    const removed = await api.request(`/api/checkouts/${sale.id}/lines/${apples}`, {
      method: 'DELETE',
      token: cashier,
    });
    expect(await errorCode(removed)).toBe('checkout_in_progress');

    const resumed = await pay(sale, 480, 'card');
    expect(resumed.status).toBe(200);
    const paid = (await resumed.json()) as Sale;
    expect(paid.status).toBe('paid');
    expect(paid.lines.map(({ gencod, quantity }) => ({ gencod, quantity }))).toEqual([
      { gencod: apples, quantity: 2 },
    ]);
    const onHand = async (gencod: string) =>
      stock.parse(await (await api.request(`/api/stock/${gencod}`, { token: admin })).json())
        .onHand;
    expect(await onHand(apples)).toBe(3);
    expect(await onHand(milk)).toBe(5);
    expect(await errorCode(await setLine(sale, milk, 3))).toBe('checkout_locked');
  });
});

describe('justificatifs', () => {
  let sale: Sale;

  beforeAll(async () => {
    await setStock(apples, 10);
    sale = await newSale();
    await setLine(sale, apples, 1);
  });

  it('exige une vente payée pour la facture et les envois', async () => {
    const invoice = await api.request(`/api/checkouts/${sale.id}/invoice`, {
      body: { address: '1 rue de la Paix', name: 'Client' },
      method: 'PUT',
      token: cashier,
    });
    expect(await errorCode(invoice)).toBe('checkout_unpaid');
    const email = await api.request(`/api/checkouts/${sale.id}/documents/ticket/email`, {
      method: 'POST',
      token: cashier,
    });
    expect(await errorCode(email)).toBe('checkout_unpaid');
  });

  it('émet une seule facture et rend le ticket PDF par le microservice receipt', async () => {
    await pay(sale, 240, 'card');
    const checkout = `/api/checkouts/${sale.id}`;
    const before = await api.request(checkout, { token: cashier });
    expect(await before.json()).toMatchObject({ invoiceIssued: false });

    const issue = (name: string) =>
      api.request(`/api/checkouts/${sale.id}/invoice`, {
        body: { address: '1 rue de la Paix', name },
        method: 'PUT',
        token: cashier,
      });
    const first = (await (await issue('Client')).json()) as { number: number };
    const again = (await (await issue('Client')).json()) as { number: number };
    expect(again.number).toBe(first.number);
    expect(await errorCode(await issue('Autre client'))).toBe('invoice_exists');

    const after = await api.request(checkout, { token: cashier });
    expect(await after.json()).toMatchObject({ invoiceIssued: true });

    const pdf = await api.request(`/api/checkouts/${sale.id}/documents/invoice`, {
      token: cashier,
    });
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
    expect(await pdf.text()).toContain('%PDF');
    expect(api.pdf.payloads.at(-1)).toMatchObject({ invoice: { name: 'Client' }, type: 'invoice' });
  });

  it('planifie l’envoi par mail seulement avec une carte de fidélité', async () => {
    const path = `/api/checkouts/${sale.id}/documents/ticket/email`;
    expect(await errorCode(await api.request(path, { method: 'POST', token: cashier }))).toBe(
      'loyalty_card_required',
    );
    const paidWithCard = await newSale();
    const code = await cardCode('envoi@example.test');
    await api.request(`/api/checkouts/${paidWithCard.id}/loyalty-card`, {
      body: { code },
      method: 'PUT',
      token: cashier,
    });
    await setLine(paidWithCard, apples, 1);
    await pay(paidWithCard, 240, 'card');

    const emailPath = `/api/checkouts/${paidWithCard.id}/documents/ticket/email`;
    const queued = await api.request(emailPath, { method: 'POST', token: cashier });
    expect(queued.status).toBe(202);
    const delivery = (await queued.json()) as Delivery;
    expect(delivery).toMatchObject({ status: 'pending' });

    const twice = (await (
      await api.request(emailPath, { method: 'POST', token: cashier })
    ).json()) as Delivery;
    expect(twice.id).toBe(delivery.id);
    const status = await api.request(emailPath, { token: cashier });
    expect(await status.json()).toMatchObject({ id: delivery.id, status: 'pending' });

    const invoicePath = `/api/checkouts/${paidWithCard.id}/documents/invoice/email`;
    expect(
      await errorCode(await api.request(invoicePath, { method: 'POST', token: cashier })),
    ).toBe('invoice_not_found');

    await api.request(`/api/checkouts/${paidWithCard.id}/invoice`, {
      body: { address: '1 rue de la Paix', name: 'Camille Martin' },
      method: 'PUT',
      token: cashier,
    });
    const beforeConsent = await api.request(invoicePath, { token: cashier });
    expect(await errorCode(beforeConsent)).toBe('delivery_not_found');

    const outdated = await api.request(invoicePath, {
      body: { recipientEmail: 'ancienne-adresse@example.test' },
      method: 'POST',
      token: cashier,
    });
    expect(await errorCode(outdated)).toBe('recipient_changed');

    const sendInvoice = await api.request(invoicePath, {
      body: { recipientEmail: 'envoi@example.test' },
      method: 'POST',
      token: cashier,
    });
    expect(sendInvoice.status).toBe(202);
    expect(await sendInvoice.json()).toMatchObject({ status: 'pending' });
  });
});
