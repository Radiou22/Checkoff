import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { ImportedArticle } from '@checkoff/contracts';
import { Database } from '@checkoff/infra';

import type { TestApi } from './testing.js';
import { errorCode, startApi } from './testing.js';

const nutella = '3017620422003';
const realFetch = globalThis.fetch;
let api: TestApi;
let admin: string;

/**
 * Remplace seulement les appels vers Open Food Facts et Open Prices ; l'API locale reste
 * joignable. Sans relevé fourni, Open Prices ne connaît aucun prix. Renvoie les URL demandées à
 * Open Food Facts.
 */
function openFoodFacts(
  reply: (url: URL) => Promise<Response>,
  prices: () => Promise<Response> = () => Promise.resolve(Response.json({ items: [] })),
): URL[] {
  const calls: URL[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === 'prices.openfoodfacts.org') return prices();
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
  it('renvoie un aperçu sans créer d’article ni de stock avant la confirmation', async () => {
    const barcode = '3560070123457';
    const remote = openFoodFacts(async () =>
      Response.json({
        code: barcode,
        product: {
          brands: 'Maison',
          categories: 'Céréales',
          product_name_fr: 'Flocons',
          quantity: '500 g',
        },
        status: 1,
      }),
    );

    const response = await api.request(`/api/articles/${barcode}/preview`, { token: admin });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      article: {
        brand: 'Maison',
        category: 'Céréales',
        gencod: barcode,
        name: 'Flocons',
        unitPriceCents: null,
      },
      quantity: '500 g',
    });
    expect(remote.map(({ pathname }) => pathname)).toEqual([`/api/v2/product/${barcode}.json`]);
    expect((await api.request(`/api/articles/${barcode}`, { token: admin })).status).toBe(404);
    expect((await api.request(`/api/stock/${barcode}`, { token: admin })).status).toBe(404);

    const cached = await api.request(`/api/articles/${barcode}/preview`, { token: admin });
    expect(await cached.json()).toMatchObject({ article: { name: 'Flocons' } });
    expect(remote).toHaveLength(1);

    const created = await api.request('/api/articles', {
      body: {
        brand: 'Maison',
        category: 'Céréales',
        gencod: barcode,
        name: 'Flocons',
        unitPriceCents: 340,
        useOpenFoodFacts: true,
        vatRateBps: 550,
      },
      method: 'POST',
      token: admin,
    });
    expect(created.status).toBe(201);
    const article = await api.request(`/api/articles/${barcode}`, { token: admin });
    expect(await article.json()).toMatchObject({ source: 'openfoodfacts', unitPriceCents: 340 });
    const stock = await api.request(`/api/stock/${barcode}`, { token: admin });
    expect(await stock.json()).toMatchObject({ onHand: 0 });

    const db = new Database();
    try {
      await db.pool.query(
        "UPDATE open_food_facts SET fetched_at=now() - interval '2 days' WHERE gencod=$1",
        [barcode],
      );
    } finally {
      await db.onApplicationShutdown();
    }

    vi.restoreAllMocks();
    const unavailable = openFoodFacts(async () => new Response(null, { status: 503 }));
    const fallback = await api.request(`/api/articles/${barcode}/preview`, { token: admin });
    expect(await fallback.json()).toMatchObject({ article: { name: 'Flocons' } });
    expect(unavailable).toHaveLength(1);
  });

  it('récupère la photo Open Food Facts à l’aperçu et la garde à la création', async () => {
    const barcode = '3560070123464';
    const photo =
      'https://images.openfoodfacts.org/images/products/356/007/012/3464/front_fr.4.200.jpg';
    openFoodFacts(async () =>
      Response.json({
        code: barcode,
        product: {
          image_front_small_url: photo,
          image_front_url: photo.replace('.200.', '.400.'),
          product_name_fr: 'Muesli',
        },
        status: 1,
      }),
    );

    const preview = await api.request(`/api/articles/${barcode}/preview`, { token: admin });
    expect(await preview.json()).toMatchObject({ article: { imageUrl: photo } });

    const body = {
      brand: 'Maison',
      category: 'Céréales',
      gencod: barcode,
      name: 'Muesli',
      unitPriceCents: 299,
      vatRateBps: 550,
    };
    const forged = await api.request('/api/articles', {
      body: { ...body, imageUrl: 'https://images.openfoodfacts.org/autre.jpg' },
      method: 'POST',
      token: admin,
    });
    expect(forged.status).toBe(400);

    const created = await api.request('/api/articles', {
      body: { ...body, useOpenFoodFacts: true },
      method: 'POST',
      token: admin,
    });
    expect(await created.json()).toMatchObject({ imageUrl: photo });
    const article = await api.request(`/api/articles/${barcode}`, { token: admin });
    expect(await article.json()).toMatchObject({ imageUrl: photo });
    const scanned = await api.request('/api/articles/scan', {
      body: { gencod: barcode },
      method: 'POST',
      token: admin,
    });
    expect(await scanned.json()).toMatchObject({ imageUrl: photo });
  });

  it('ignore une photo qui ne vient pas d’Open Food Facts et n’en met pas en saisie manuelle', async () => {
    const barcode = '3560070123471';
    openFoodFacts(async () =>
      Response.json({
        code: barcode,
        product: {
          // URL volontairement en HTTP : l'API doit la refuser.
          // eslint-disable-next-line sonarjs/no-clear-text-protocols
          image_front_small_url: 'http://images.openfoodfacts.org/images/products/x.200.jpg',
          image_front_url: 'https://tracker.example/pixel.jpg',
          product_name_fr: 'Granola',
        },
        status: 1,
      }),
    );

    const imported = await importProduct(barcode);
    expect(((await imported.json()) as ImportedArticle).article.imageUrl).toBeNull();

    const manual = await api.request('/api/articles', {
      body: {
        brand: 'Maison',
        category: 'Épicerie',
        gencod: '3560070123488',
        name: 'Sucre',
        unitPriceCents: 120,
        vatRateBps: 550,
      },
      method: 'POST',
      token: admin,
    });
    expect(await manual.json()).toMatchObject({ imageUrl: null, source: null });
  });

  it('importe directement la photo avec la fiche', async () => {
    const barcode = '3560070123495';
    const photo =
      'https://images.openfoodfacts.org/images/products/356/007/012/3495/front_fr.3.400.jpg';
    openFoodFacts(async () =>
      Response.json({
        code: barcode,
        product: { image_front_url: photo, product_name_fr: 'Biscottes' },
        status: 1,
      }),
    );

    const imported = (await (await importProduct(barcode)).json()) as ImportedArticle;
    expect(imported.article.imageUrl).toBe(photo);
    const article = await api.request(`/api/articles/${barcode}`, { token: admin });
    expect(await article.json()).toMatchObject({ imageUrl: photo });
  });

  it('refuse une provenance Open Food Facts sans référence vérifiable', async () => {
    const article = {
      brand: 'Maison',
      category: 'Céréales',
      gencod: '0123456789',
      name: 'Flocons',
      unitPriceCents: 340,
      vatRateBps: 550,
    };
    const options = { method: 'POST', token: admin };
    const claimed = await api.request('/api/articles', {
      ...options,
      body: { ...article, source: 'openfoodfacts' },
    });
    expect(await errorCode(claimed)).toBe('invalid_input');

    const missing = await api.request('/api/articles', {
      ...options,
      body: { ...article, useOpenFoodFacts: true },
    });
    expect(await errorCode(missing)).toBe('article_reference_missing');

    const manual = await api.request('/api/articles', { ...options, body: article });
    expect(manual.status).toBe(201);
    expect(await manual.json()).toMatchObject({ source: null });
  });

  it('limite le scan aux articles déjà importés par un administrateur', async () => {
    const username = 'scan.caisse';
    const password = 'caissier-password';
    const created = await api.request('/api/users', {
      body: { password, username },
      method: 'POST',
      token: admin,
    });
    expect(created.status).toBe(201);
    const token = await api.login(username, password);
    const barcode = '0036000291452';
    const remote = openFoodFacts(async () =>
      Response.json({
        code: barcode,
        product: { product_name_fr: 'Produit scanné' },
        status: 1,
      }),
    );

    const options = { body: { gencod: barcode }, method: 'POST', token };
    expect(await errorCode(await api.request('/api/articles/import', options))).toBe(
      'permission_required',
    );
    const missing = await api.request('/api/articles/scan', options);
    expect(await errorCode(missing)).toBe('article_not_found');
    expect(remote).toHaveLength(0);

    const imported = await importProduct(barcode);
    expect(imported.status).toBe(200);
    const response = await api.request('/api/articles/scan', {
      ...options,
      body: { gencod: barcode.slice(1) },
    });
    expect(response.status).toBe(200);
    const article: unknown = await response.json();
    expect(article).toMatchObject({
      gencod: barcode,
      name: 'Produit scanné',
      source: 'openfoodfacts',
      unitPriceCents: null,
      vatRateBps: null,
    });

    const stored = await api.request(`/api/articles/${barcode}`, { token });
    expect(await stored.json()).toEqual(article);
    const stock = await api.request(`/api/stock/${barcode}`, { token });
    expect(await stock.json()).toMatchObject({ onHand: 0 });

    const alternate = await importProduct(barcode.slice(1));
    expect(await alternate.json()).toMatchObject({ article: { gencod: barcode } });

    expect(remote.map(({ pathname }) => pathname)).toEqual([`/api/v2/product/${barcode}.json`]);
  });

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

    const priced = await api.request(`/api/articles/${nutella}`, {
      body: { unitPriceCents: 349, vatRateBps: 550 },
      method: 'PATCH',
      token: admin,
    });
    expect(await priced.json()).toMatchObject({ unitPriceCents: 349 });
    const stocked = await api.request(`/api/stock/${nutella}`, {
      body: { expectedOnHand: 0, onHand: 6 },
      method: 'PUT',
      token: admin,
    });
    expect(await stocked.json()).toMatchObject({ onHand: 6 });
    const sold = await api.request(`/api/checkouts/${sale.id}/lines/${nutella}`, {
      body: { quantity: 1 },
      method: 'PUT',
      token: admin,
    });
    expect(sold.status).toBe(200);
  });

  it('propose le prix médian et la TVA de la catégorie à l’aperçu comme à l’import', async () => {
    const barcode = '3560070123501';
    openFoodFacts(
      async () =>
        Response.json({
          code: barcode,
          product: {
            categories_tags: ['en:snacks', 'en:chocolates', 'en:milk-chocolates'],
            product_name_fr: 'Chocolat au lait',
          },
          status: 1,
        }),
      async () =>
        Response.json({
          items: [
            { currency: 'EUR', price: 1.99 },
            { currency: 'EUR', price: 2.49 },
            { currency: 'EUR', price: 2.19 },
          ],
        }),
    );

    const preview = await api.request(`/api/articles/${barcode}/preview`, { token: admin });
    expect(await preview.json()).toMatchObject({
      article: { unitPriceCents: 219, vatRateBps: 550 },
      pricing: { priceSamples: 3, unitPriceCents: 219, vatReason: 'chocolat en tablette' },
    });

    const imported = (await (await importProduct(barcode)).json()) as ImportedArticle;
    expect(imported.article).toMatchObject({ unitPriceCents: 219, vatRateBps: 550 });
    const stored = await api.request(`/api/articles/${barcode}`, { token: admin });
    expect(await stored.json()).toMatchObject({ unitPriceCents: 219, vatRateBps: 550 });
  });

  it('importe la fiche sans prix quand Open Prices est en panne', async () => {
    const barcode = '3560070123518';
    openFoodFacts(
      async () =>
        Response.json({
          code: barcode,
          product: { categories_tags: ['en:confectioneries'], product_name_fr: 'Bonbons' },
          status: 1,
        }),
      () => Promise.reject(new TypeError('fetch failed')),
    );

    const imported = (await (await importProduct(barcode)).json()) as ImportedArticle;
    expect(imported.article).toMatchObject({ unitPriceCents: null, vatRateBps: 2000 });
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
