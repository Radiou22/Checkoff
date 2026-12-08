import 'reflect-metadata';
import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Article, ImportedArticle, Stock } from '@checkoff/contracts';
import type { TestService } from '@checkoff/service/testing';
import { errorCode, startTestService } from '@checkoff/service/testing';
import { StockModule } from '@checkoff/stock';
import { resetDatabase, resetRedis, testEnvironment } from '@checkoff/testing';

import { ArticlesModule } from './articles.js';

const apples = '3760123456789';
const realFetch = globalThis.fetch;
let articles: TestService;
let stock: TestService;

/** Remplace seulement Open Food Facts ; les services locaux restent joignables. */
function openFoodFacts(reply: () => Promise<Response>): URL[] {
  const calls: URL[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== 'world.openfoodfacts.org') return realFetch(input, init);
    calls.push(url);
    return reply();
  });
  return calls;
}

function product(code: string, fields: Record<string, unknown>) {
  return () => Promise.resolve(Response.json({ code, product: fields, status: 1 }));
}

function importProduct(gencod: string) {
  return articles.request('/internal/articles/import', { body: { gencod }, method: 'POST' });
}

function create(body: Record<string, unknown>) {
  return articles.request('/internal/articles', { body, method: 'POST' });
}

async function onHand(gencod: string): Promise<number | string> {
  const response = await stock.request(`/internal/stock/${gencod}`);
  return response.ok ? ((await response.json()) as Stock).onHand : errorCode(response);
}

const manual = {
  brand: 'Maison',
  category: 'Céréales',
  name: 'Flocons',
  unitPriceCents: 340,
  vatRateBps: 550,
};

beforeAll(async () => {
  Object.assign(process.env, testEnvironment);
  await resetDatabase('articles');
  await resetRedis(7);
  stock = await startTestService(StockModule);
  process.env.STOCK_URL = stock.url;
  articles = await startTestService(ArticlesModule);
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await articles.close();
  await stock.close();
});

describe('base articles', () => {
  it('liste, sert une fiche depuis le cache Redis et l’invalide à la modification', async () => {
    expect((await articles.request('/health', { token: null })).status).toBe(200);
    const page = (await (await articles.request('/internal/articles')).json()) as {
      items: Article[];
    };
    expect(page.items.some(({ gencod }) => gencod === apples)).toBe(true);
    const next = await articles.request(`/internal/articles?after=${apples}`);
    expect(await next.json()).toMatchObject({ nextAfter: null });

    const first = (await (
      await articles.request(`/internal/articles/${apples}`)
    ).json()) as Article;
    const cached = await articles.request(`/internal/articles/${apples}`);
    expect(await cached.json()).toEqual(first);
    const updated = await articles.request(`/internal/articles/${apples}`, {
      body: { unitPriceCents: 999 },
      method: 'PATCH',
    });
    expect(await updated.json()).toMatchObject({ name: first.name, unitPriceCents: 999 });
    const fresh = await articles.request(`/internal/articles/${apples}`);
    expect(await fresh.json()).toMatchObject({ unitPriceCents: 999 });

    expect(await errorCode(await articles.request('/internal/articles/00000000'))).toBe(
      'article_not_found',
    );
    const unknown = await articles.request('/internal/articles/00000000', {
      body: { name: 'Rien' },
      method: 'PATCH',
    });
    expect(await errorCode(unknown)).toBe('article_not_found');
  });

  it('crée un article avec son stock à zéro et refuse un doublon', async () => {
    const created = await create({ ...manual, gencod: '0123456789' });
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ imageUrl: null, source: null });
    expect(await onHand('0123456789')).toBe(0);
    expect(await errorCode(await create({ ...manual, gencod: '0123456789' }))).toBe(
      'article_exists',
    );
    const missing = await create({ ...manual, gencod: '0123456796', useOpenFoodFacts: true });
    expect(await errorCode(missing)).toBe('article_reference_missing');
  });

  it('ne crée pas l’article quand le service stock ne répond pas', async () => {
    const down = openFoodFacts(() => Promise.reject(new Error('Ne doit pas être appelé.')));
    vi.mocked(globalThis.fetch).mockImplementation((input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.href.startsWith(stock.url)) return Promise.reject(new TypeError('fetch failed'));
      return realFetch(input, init);
    });
    const failed = await create({ ...manual, gencod: '0123456802' });
    expect(failed.status).toBe(503);
    expect(await errorCode(failed)).toBe('service_unavailable');
    vi.restoreAllMocks();
    expect(await errorCode(await articles.request('/internal/articles/0123456802'))).toBe(
      'article_not_found',
    );
    expect(down).toHaveLength(0);
  });

  it('retrouve un GENCOD scanné sous sa forme UPC-A ou EAN-13', async () => {
    const scan = (gencod: string) =>
      articles.request('/internal/articles/scan', { body: { gencod }, method: 'POST' });
    expect(await errorCode(await scan('0036000291452'))).toBe('article_not_found');
    await create({ ...manual, gencod: '036000291452', name: 'UPC' });
    expect(await (await scan('0036000291452')).json()).toMatchObject({ gencod: '036000291452' });
  });
});

describe('suppression', () => {
  it('retire l’article et son stock, puis répond 404', async () => {
    await create({ ...manual, gencod: '0123456819', name: 'À retirer' });
    const removed = await articles.request('/internal/articles/0123456819', { method: 'DELETE' });
    expect(removed.status).toBe(204);
    expect(await errorCode(await articles.request('/internal/articles/0123456819'))).toBe(
      'article_not_found',
    );
    expect(await onHand('0123456819')).toBe('article_not_found');
    const again = await articles.request('/internal/articles/0123456819', { method: 'DELETE' });
    expect(await errorCode(again)).toBe('article_not_found');
  });

  it('garde l’article si le service stock ne répond pas', async () => {
    await create({ ...manual, gencod: '0123456826', name: 'Toujours là' });
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.href.startsWith(stock.url)) return Promise.reject(new TypeError('fetch failed'));
      return realFetch(input, init);
    });
    const failed = await articles.request('/internal/articles/0123456826', { method: 'DELETE' });
    expect(await errorCode(failed)).toBe('service_unavailable');
    vi.restoreAllMocks();
    expect((await articles.request('/internal/articles/0123456826')).status).toBe(200);
    expect(await onHand('0123456826')).toBe(0);
  });
});

describe('Open Food Facts', () => {
  it('prévisualise sans rien créer, puis crée la fiche avec sa photo', async () => {
    const barcode = '3560070123464';
    const photo = 'https://images.openfoodfacts.org/images/products/356/007/012/3464/front.jpg';
    const remote = openFoodFacts(
      product(barcode, {
        brands: 'Maison',
        categories: 'Petit-déjeuner, Céréales',
        image_front_small_url: photo,
        product_name_fr: 'Muesli',
        quantity: '750 g',
      }),
    );
    const preview = await articles.request(`/internal/articles/${barcode}/preview`);
    expect(await preview.json()).toMatchObject({
      article: { category: 'Céréales', imageUrl: photo, name: 'Muesli' },
      quantity: '750 g',
    });
    expect(await onHand(barcode)).toBe('article_not_found');

    const created = await create({ ...manual, gencod: barcode, useOpenFoodFacts: true });
    expect(await created.json()).toMatchObject({ imageUrl: photo, source: 'openfoodfacts' });
    expect(await onHand(barcode)).toBe(0);
    expect(remote).toHaveLength(1);
  });

  it('importe une fiche sans prix, réutilise le cache et accepte l’autre forme du GENCOD', async () => {
    const barcode = '0036000291469';
    const remote = openFoodFacts(product(barcode, { product_name: 'Produit importé' }));
    const imported = (await (await importProduct(barcode)).json()) as ImportedArticle;
    expect(imported).toMatchObject({
      article: { brand: 'Marque non renseignée', name: 'Produit importé', unitPriceCents: null },
      onHand: 0,
      reference: { quantity: null },
    });
    const again = (await (await importProduct(barcode.slice(1))).json()) as ImportedArticle;
    expect(again.article.gencod).toBe(barcode);
    expect(remote).toHaveLength(1);
  });

  it('renvoie un article du magasin tel quel, sans interroger Open Food Facts', async () => {
    const remote = openFoodFacts(() => Promise.reject(new Error('Ne doit pas être appelé.')));
    const store = (await (await importProduct(apples)).json()) as ImportedArticle;
    expect(store).toMatchObject({ article: { gencod: apples }, reference: null });
    expect(remote).toHaveLength(0);
  });

  it('distingue produit absent, fiche illisible, quota et service indisponible', async () => {
    openFoodFacts(() => Promise.resolve(new Response(null, { status: 404 })));
    expect(await errorCode(await importProduct('12345670'))).toBe(
      'openfoodfacts_product_not_found',
    );
    vi.restoreAllMocks();
    openFoodFacts(() => Promise.resolve(Response.json({ status: 'oui' })));
    expect(await errorCode(await importProduct('12345687'))).toBe('openfoodfacts_invalid_response');
    vi.restoreAllMocks();
    openFoodFacts(() => Promise.resolve(new Response(null, { status: 429 })));
    expect(await errorCode(await importProduct('12345694'))).toBe('openfoodfacts_rate_limit');
    vi.restoreAllMocks();
    openFoodFacts(() => Promise.reject(new TypeError('fetch failed')));
    const down = await importProduct('12345601');
    expect(down.status).toBe(503);
    expect(await errorCode(down)).toBe('openfoodfacts_unavailable');
  });

  it('garde une fiche expirée quand Open Food Facts ne répond plus', async () => {
    const barcode = '3560070123457';
    openFoodFacts(product(barcode, { product_name_fr: 'Flocons' }));
    await articles.request(`/internal/articles/${barcode}/preview`);
    vi.restoreAllMocks();
    const redis = new Redis(process.env.REDIS_URL ?? '');
    await redis.del('checkoff:openfoodfacts:requests');
    redis.disconnect();
    const { default: pg } = await import('pg');
    const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    await db.query(
      "UPDATE open_food_facts SET fetched_at=now() - interval '2 days' WHERE gencod=$1",
      [barcode],
    );
    await db.end();
    const unavailable = openFoodFacts(() => Promise.resolve(new Response(null, { status: 503 })));
    const fallback = await articles.request(`/internal/articles/${barcode}/preview`);
    expect(await fallback.json()).toMatchObject({ article: { name: 'Flocons' } });
    expect(unavailable).toHaveLength(1);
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
    expect(await errorCode(await importProduct('12345618'))).toBe('openfoodfacts_rate_limit');
    expect(remote).toHaveLength(0);
  });
});
