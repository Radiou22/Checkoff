import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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

  it('enregistre prix, TVA et stock seulement si le stock affiché est toujours exact', async () => {
    const stale = await api.request(`/api/articles/${apples}/configuration`, {
      body: { expectedOnHand: 30, onHand: 50, unitPriceCents: 250, vatRateBps: 550 },
      method: 'PUT',
      token: admin,
    });
    expect(stale.status).toBe(409);
    expect(await errorCode(stale)).toBe('stock_changed');

    const saved = await api.request(`/api/articles/${apples}/configuration`, {
      body: { expectedOnHand: 12, onHand: 50, unitPriceCents: 250, vatRateBps: 550 },
      method: 'PUT',
      token: admin,
    });
    expect(await saved.json()).toMatchObject({ unitPriceCents: 250 });
    const stock = await api.request(`/api/stock/${apples}`, { token: admin });
    expect(await stock.json()).toMatchObject({ onHand: 50 });
  });
});

describe('cartes de fidélité', () => {
  it('crée, modifie et supprime une carte', async () => {
    const body = { code: 'CARTE-1', email: 'client@example.test' };
    const created = await api.request('/api/loyalty-cards', { body, method: 'POST', token: admin });
    expect(await created.json()).toEqual({ code: 'CARTE-1' });
    const duplicate = await api.request('/api/loyalty-cards', {
      body,
      method: 'POST',
      token: admin,
    });
    expect(await errorCode(duplicate)).toBe('loyalty_card_exists');

    const updated = await api.request('/api/loyalty-cards/CARTE-1', {
      body: { email: 'nouveau@example.test' },
      method: 'PATCH',
      token: admin,
    });
    expect(updated.status).toBe(200);
    const removed = await api.request('/api/loyalty-cards/CARTE-1', {
      method: 'DELETE',
      token: admin,
    });
    expect(removed.status).toBe(204);
    const gone = await api.request('/api/loyalty-cards/CARTE-1', {
      body: { email: 'nouveau@example.test' },
      method: 'PATCH',
      token: admin,
    });
    expect(gone.status).toBe(404);
  });
});
