import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loyaltyResult } from '@checkoff/contracts';

import type { TestApi } from './testing.js';
import { errorCode, startApi } from './testing.js';

const apples = '3760123456789';
let api: TestApi;
let admin: string;

beforeAll(async () => {
  api = await startApi('catalog', 2);
  admin = await api.login();
});

afterAll(async () => {
  await api.close();
});

describe('catalogue', () => {
  it('liste le catalogue prérempli et sert une fiche depuis le cache Redis', async () => {
    const list = await api.request('/api/articles', { token: admin });
    const page = (await list.json()) as { items: { gencod: string }[]; nextAfter: null };
    expect(page.items).toHaveLength(4);
    expect(page.nextAfter).toBeNull();

    for (let read = 0; read < 2; read += 1) {
      const response = await api.request(`/api/articles/${apples}`, { token: admin });
      expect(await response.json()).toMatchObject({
        name: 'Pommes Pink Lady',
        unitPriceCents: 240,
      });
    }
    expect(await errorCode(await api.request('/api/articles/00000000', { token: admin }))).toBe(
      'article_not_found',
    );
  });

  it('crée un article avec son stock, refuse un doublon et invalide le cache à la modification', async () => {
    const article = {
      brand: 'Fromagerie',
      category: 'Produits frais',
      gencod: '00012345',
      name: 'Comté',
      unitPriceCents: 590,
      vatRateBps: 550,
    };
    const created = await api.request('/api/articles', {
      body: article,
      method: 'POST',
      token: admin,
    });
    expect(created.status).toBe(201);
    const again = await api.request('/api/articles', {
      body: article,
      method: 'POST',
      token: admin,
    });
    expect(await errorCode(again)).toBe('article_exists');

    await api.request('/api/articles/00012345', { token: admin });
    const patched = await api.request('/api/articles/00012345', {
      body: { unitPriceCents: 620 },
      method: 'PATCH',
      token: admin,
    });
    expect(await patched.json()).toMatchObject({ name: 'Comté', unitPriceCents: 620 });
    const reread = await api.request('/api/articles/00012345', { token: admin });
    expect(await reread.json()).toMatchObject({ unitPriceCents: 620 });
    const missing = await api.request('/api/articles/00000000', {
      body: { name: 'Fantôme' },
      method: 'PATCH',
      token: admin,
    });
    expect(await errorCode(missing)).toBe('article_not_found');
  });

  it('garde une seule des deux modifications simultanées de la même fiche, sur deux instances', async () => {
    const shown = {
      brand: 'Fromagerie',
      category: 'Produits frais',
      name: 'Comté',
      soldByWeight: false,
      unitPriceCents: 620,
      vatRateBps: 550,
    };
    const edit = (unitPriceCents: number) =>
      api.request('/api/articles/00012345', {
        body: { expected: shown, unitPriceCents },
        method: 'PATCH',
        token: admin,
      });

    const results = await Promise.all([edit(700), edit(800)]);
    const statuses = results.map((response) => response.status).toSorted((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
    const refused = results.find((response) => response.status === 409);
    expect(await errorCode(refused ?? new Response())).toBe('article_changed');
    const winner = results.find((response) => response.status === 200);
    const { unitPriceCents } = (await winner?.json()) as { unitPriceCents: number };
    const stored = await api.request('/api/articles/00012345', { token: admin });
    expect(await stored.json()).toMatchObject({ unitPriceCents });

    // Une saisie qui repart de la fiche à jour passe.
    const retried = await api.request('/api/articles/00012345', {
      body: { expected: { ...shown, unitPriceCents }, unitPriceCents: 650 },
      method: 'PATCH',
      token: admin,
    });
    expect(await retried.json()).toMatchObject({ unitPriceCents: 650 });
  });

  it('sérialise deux créations concurrentes avec les formes UPC-A et EAN-13 du même article', async () => {
    const product = {
      brand: 'Maison',
      category: 'Épicerie',
      name: 'Biscuits',
      unitPriceCents: 240,
      vatRateBps: 550,
    };
    const codes = ['012345678905', '0012345678905'];
    const results = await Promise.all(
      codes.map((gencod) =>
        api.request('/api/articles', {
          body: { ...product, gencod },
          method: 'POST',
          token: admin,
        }),
      ),
    );

    expect(results.map(({ status }) => status).toSorted((left, right) => left - right)).toEqual([
      201, 409,
    ]);
    const stock = await Promise.all(
      codes.map((gencod) => api.request(`/api/stock/${gencod}`, { token: admin })),
    );
    expect(stock.map(({ status }) => status).toSorted((left, right) => left - right)).toEqual([
      200, 404,
    ]);
  });

  it('expose et corrige le stock', async () => {
    const stock = await api.request(`/api/stock/${apples}`, { token: admin });
    expect(await stock.json()).toEqual({ available: 30, gencod: apples, onHand: 30, reserved: 0 });
    const unchecked = await api.request(`/api/stock/${apples}`, {
      body: { onHand: 12 },
      method: 'PUT',
      token: admin,
    });
    expect(await errorCode(unchecked)).toBe('invalid_input');

    const updated = await api.request(`/api/stock/${apples}`, {
      body: { expectedOnHand: 30, onHand: 12 },
      method: 'PUT',
      token: admin,
    });
    expect(await updated.json()).toMatchObject({ onHand: 12 });

    const stale = await api.request(`/api/stock/${apples}`, {
      body: { expectedOnHand: 30, onHand: 15 },
      method: 'PUT',
      token: admin,
    });
    expect(stale.status).toBe(409);
    expect(await errorCode(stale)).toBe('stock_changed');

    const confirmed = await api.request(`/api/stock/${apples}`, {
      body: { expectedOnHand: 12, onHand: 12 },
      method: 'PUT',
      token: admin,
    });
    expect(await confirmed.json()).toMatchObject({ onHand: 12 });
    const inventory = await api.request('/api/stock', { token: admin });
    const page = (await inventory.json()) as { items: { gencod: string; onHand: number }[] };
    expect(page.items.find((item) => item.gencod === apples)?.onHand).toBe(12);
    expect(await errorCode(await api.request('/api/stock/00000000', { token: admin }))).toBe(
      'article_not_found',
    );
    const missing = await api.request('/api/stock/00000000', {
      body: { expectedOnHand: 0, onHand: 1 },
      method: 'PUT',
      token: admin,
    });
    expect(await errorCode(missing)).toBe('article_not_found');
  });

  it('enregistre prix et TVA dans la base articles, le stock dans le service stock', async () => {
    const priced = await api.request(`/api/articles/${apples}`, {
      body: { unitPriceCents: 250, vatRateBps: 550 },
      method: 'PATCH',
      token: admin,
    });
    expect(await priced.json()).toMatchObject({ unitPriceCents: 250, vatRateBps: 550 });
    const stocked = await api.request(`/api/stock/${apples}`, {
      body: { expectedOnHand: 12, onHand: 50 },
      method: 'PUT',
      token: admin,
    });
    expect(await stocked.json()).toMatchObject({ onHand: 50 });
  });
});

describe('suppression d’un article', () => {
  it('réserve la suppression à l’administrateur et garde les ventes passées lisibles', async () => {
    const code = '0123456833';
    const product = {
      brand: 'Maison',
      category: 'Épicerie',
      gencod: code,
      name: 'Article retiré',
      unitPriceCents: 300,
      vatRateBps: 550,
    };
    expect(
      (await api.request('/api/articles', { body: product, method: 'POST', token: admin })).status,
    ).toBe(201);
    await api.request(`/api/stock/${code}`, {
      body: { expectedOnHand: 0, onHand: 3 },
      method: 'PUT',
      token: admin,
    });
    const sale = (await (
      await api.request('/api/checkouts', { method: 'POST', token: admin })
    ).json()) as { id: string };
    await api.request(`/api/checkouts/${sale.id}/lines/${code}`, {
      body: { quantity: 1 },
      method: 'PUT',
      token: admin,
    });
    const paid = await api.request(`/api/checkouts/${sale.id}/finalize`, {
      body: { method: 'cash', tenderedCents: 500 },
      method: 'POST',
      token: admin,
    });
    expect(paid.status).toBe(200);

    const credentials = { password: 'caissier-password', username: 'caisse.suppression' };
    await api.request('/api/users', { body: credentials, method: 'POST', token: admin });
    const cashier = await api.login(credentials.username, credentials.password);
    const refused = await api.request(`/api/articles/${code}`, {
      method: 'DELETE',
      token: cashier,
    });
    expect(await errorCode(refused)).toBe('permission_required');

    const removed = await api.request(`/api/articles/${code}`, { method: 'DELETE', token: admin });
    expect(removed.status).toBe(204);
    expect(await errorCode(await api.request(`/api/articles/${code}`, { token: admin }))).toBe(
      'article_not_found',
    );
    expect(await errorCode(await api.request(`/api/stock/${code}`, { token: admin }))).toBe(
      'article_not_found',
    );
    const history = await api.request(`/api/checkouts/${sale.id}`, { token: admin });
    expect(await history.json()).toMatchObject({
      lines: [{ gencod: code, name: 'Article retiré' }],
      status: 'paid',
    });
  });
});

describe('cartes de fidélité', () => {
  it('crée, modifie et supprime une carte', async () => {
    const body = {
      billingAddress: '  12 rue des Lilas, 75011 Paris  ',
      email: 'client@example.test',
      firstName: 'Camille',
      lastName: 'Martin',
    };
    const created = await api.request('/api/loyalty-cards', { body, method: 'POST', token: admin });
    expect(created.status).toBe(201);
    const { code } = loyaltyResult.parse(await created.json());
    const path = `/api/loyalty-cards/${code}`;
    const duplicate = await api.request('/api/loyalty-cards', {
      body,
      method: 'POST',
      token: admin,
    });
    expect(await errorCode(duplicate)).toBe('loyalty_card_exists');

    const updated = await api.request(path, {
      body: { email: 'nouveau@example.test' },
      method: 'PATCH',
      token: admin,
    });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({ billingAddress: '12 rue des Lilas, 75011 Paris' });

    const cleared = await api.request(path, {
      body: { billingAddress: '', email: 'nouveau@example.test' },
      method: 'PATCH',
      token: admin,
    });
    expect(await cleared.json()).toMatchObject({ billingAddress: null });

    const removed = await api.request(path, {
      method: 'DELETE',
      token: admin,
    });
    expect(removed.status).toBe(204);
    const gone = await api.request(path, {
      body: { email: 'nouveau@example.test' },
      method: 'PATCH',
      token: admin,
    });
    expect(gone.status).toBe(404);
  });
});
