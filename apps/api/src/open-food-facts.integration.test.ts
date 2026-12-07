import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { ImportedArticle } from '@checkoff/contracts';

import type { TestApi } from './testing.js';
import { errorCode, startApi } from './testing.js';

const nutella = '3017620422003';
const realFetch = globalThis.fetch;
let api: TestApi;
let admin: string;

/**
 * Remplace seulement les appels vers Open Food Facts ; l'API locale reste joignable.
 * Renvoie les URL demandées à Open Food Facts.
 */
function openFoodFacts(reply: (url: URL) => Promise<Response>): URL[] {
  const calls: URL[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== 'world.openfoodfacts.org') return realFetch(input, init);
    calls.push(url);
    return reply(url);
  });
  return calls;
}

function importProduct(gencod: string) {
  return api.request('/api/articles/import', { body: { gencod }, method: 'POST', token: admin });
}

beforeAll(async () => {
  api = await startApi('openfoodfacts', 4);
  admin = await api.login();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await api.close();
});

describe('import Open Food Facts', () => {
  it('ajoute la fiche sans prix ni stock, puis bloque sa vente jusqu’à la configuration', async () => {
    const remote = openFoodFacts(() =>
      Promise.resolve(
        Response.json({
          code: nutella,
          product: { brands: 'Ferrero', product_name_fr: 'Pâte à tartiner', quantity: '400 g' },
          status: 1,
        }),
      ),
    );
    const response = await importProduct(nutella);
    expect(response.status).toBe(200);
    const imported = (await response.json()) as ImportedArticle;
    expect(imported).toMatchObject({
      article: { name: 'Pâte à tartiner', source: 'openfoodfacts', unitPriceCents: null },
      onHand: 0,
      reference: { quantity: '400 g' },
    });
    expect(remote).toHaveLength(1);
    expect(remote[0]?.pathname).toBe(`/api/v2/product/${nutella}.json`);

    const sale = (await (
      await api.request('/api/checkouts', { method: 'POST', token: admin })
    ).json()) as {
      id: string;
    };
    const line = await api.request(`/api/checkouts/${sale.id}/lines/${nutella}`, {
      body: { quantity: 1 },
      method: 'PUT',
      token: admin,
    });
    expect(await errorCode(line)).toBe('article_pricing_required');

    const configured = await api.request(`/api/articles/${nutella}/configuration`, {
      body: { expectedOnHand: 0, onHand: 6, unitPriceCents: 349, vatRateBps: 550 },
      method: 'PUT',
      token: admin,
    });
    expect(await configured.json()).toMatchObject({ unitPriceCents: 349 });
    const sold = await api.request(`/api/checkouts/${sale.id}/lines/${nutella}`, {
      body: { quantity: 1 },
      method: 'PUT',
      token: admin,
    });
    expect(sold.status).toBe(200);
  });

  it('réutilise la fiche en cache sans rappeler Open Food Facts et garde le prix du magasin', async () => {
    const remote = openFoodFacts(() => Promise.reject(new Error('Ne doit pas être appelé.')));
    const again = (await (await importProduct(nutella)).json()) as ImportedArticle;
    expect(again.article.unitPriceCents).toBe(349);
    expect(remote).toHaveLength(0);
  });

  it('renvoie un article du catalogue magasin sans interroger Open Food Facts', async () => {
    const remote = openFoodFacts(() => Promise.reject(new Error('Ne doit pas être appelé.')));
    const store = (await (await importProduct('3760123456789')).json()) as ImportedArticle;
    expect(store).toMatchObject({ article: { name: 'Pommes Pink Lady' }, reference: null });
    expect(remote).toHaveLength(0);
  });

  it('distingue un produit absent d’un service indisponible', async () => {
    openFoodFacts(() => Promise.resolve(new Response(null, { status: 404 })));
    expect(await errorCode(await importProduct('12345670'))).toBe(
      'openfoodfacts_product_not_found',
    );

    vi.restoreAllMocks();
    openFoodFacts(() => Promise.reject(new TypeError('fetch failed')));
    const down = await importProduct('12345687');
    expect(down.status).toBe(503);
    expect(await errorCode(down)).toBe('openfoodfacts_unavailable');

    vi.restoreAllMocks();
    openFoodFacts(() => Promise.resolve(new Response(null, { status: 429 })));
    expect(await errorCode(await importProduct('12345694'))).toBe('openfoodfacts_rate_limit');
  });

  it('respecte le quota partagé entre les réplicas', async () => {
    const redis = new Redis(process.env.REDIS_URL ?? '');
    const now = Date.now();
    await redis.zadd(
      'checkoff:openfoodfacts:requests',
      ...Array.from({ length: 15 }, (_, index) => [now, `occupé-${index}`]).flat(),
    );
    redis.disconnect();
    const remote = openFoodFacts(() => Promise.reject(new Error('Ne doit pas être appelé.')));
    const limited = await importProduct('12345601');
    expect(limited.status).toBe(429);
    expect(await errorCode(limited)).toBe('openfoodfacts_rate_limit');
    expect(remote).toHaveLength(0);
  });
});
