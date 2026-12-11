import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SharedRedis } from '@checkoff/service';

import { medianCents, pricingFor, suggestedPrice, vatFor } from './pricing.js';

function memoryRedis(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  const redis = {
    client: {
      get: vi.fn(async (key: string) => store.get(key) ?? null),
      set: vi.fn(async (key: string, value: string) => {
        store.set(key, value);
        return 'OK';
      }),
    },
  };
  return { redis: redis as unknown as SharedRedis, store };
}

function prices(items: unknown[], status = 200) {
  return vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async () =>
      Response.json({ items, page: 1, total: items.length }, { status }),
    );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('TVA déduite des catégories', () => {
  it('met l’alimentaire à 5,5 %', () => {
    expect(vatFor(['en:plant-based-foods', 'en:breads'])).toEqual({
      rateBps: 550,
      reason: 'produit alimentaire',
    });
  });

  it('met l’alcool, les confiseries et la margarine à 20 %', () => {
    expect(vatFor(['en:beverages', 'en:alcoholic-beverages', 'en:wines'])?.rateBps).toBe(2000);
    expect(vatFor(['en:snacks', 'en:sweet-snacks', 'en:confectioneries'])).toEqual({
      rateBps: 2000,
      reason: 'confiserie',
    });
    expect(vatFor(['en:fats', 'en:margarines'])?.reason).toBe('margarine');
    // Une pâte à tartiner chocolatée reste de l'alimentaire.
    expect(
      vatFor(['en:spreads', 'en:chocolate-spreads', 'en:confectionary-based-spreads'])?.rateBps,
    ).toBe(550);
  });

  it('distingue le chocolat en tablette des autres chocolats', () => {
    expect(vatFor(['en:chocolates', 'en:dark-chocolates'])).toEqual({
      rateBps: 550,
      reason: 'chocolat en tablette',
    });
    // Tags réels d'une tablette de chocolat noir : `chocolate-bars` veut dire tablette.
    expect(
      vatFor(['en:sweet-snacks', 'en:chocolates', 'en:chocolate-bars', 'en:dark-chocolates'])
        ?.rateBps,
    ).toBe(550);
    expect(vatFor(['en:chocolates', 'en:milk-chocolates', 'en:filled-chocolates'])?.rateBps).toBe(
      2000,
    );
    expect(vatFor(['en:chocolates', 'en:white-chocolates'])).toEqual({
      rateBps: 2000,
      reason: 'chocolat',
    });
  });

  it('ne propose rien sans catégorie exploitable', () => {
    expect(vatFor(null)).toBeNull();
    expect(vatFor([])).toBeNull();
    expect(vatFor([42, null])).toBeNull();
  });
});

describe('prix proposé', () => {
  it('prend la médiane, au centime', () => {
    expect(medianCents([1.35, 2.95, 1.49])).toBe(149);
    expect(medianCents([1, 2])).toBe(150);
  });

  it('écarte les promotions, les prix au kilo et les autres devises, puis garde le résultat', async () => {
    const fetch = prices([
      { currency: 'EUR', price: 1.5 },
      { currency: 'EUR', price: 1.7, price_is_discounted: false },
      { currency: 'EUR', price: 0.5, price_is_discounted: true },
      { currency: 'EUR', price: 9.9, price_per: 'KILOGRAM' },
      { currency: 'USD', price: 3 },
      { currency: 'EUR', price: 0 },
    ]);
    const { redis, store } = memoryRedis();

    expect(await suggestedPrice('3017620422003', redis)).toEqual({
      priceSamples: 2,
      unitPriceCents: 160,
    });
    const url = fetch.mock.calls[0]?.[0] as URL;
    expect(url.hostname).toBe('prices.openfoodfacts.org');
    expect(url.searchParams.get('product_code')).toBe('3017620422003');
    expect(url.searchParams.get('currency')).toBe('EUR');

    expect(await suggestedPrice('3017620422003', redis)).toEqual({
      priceSamples: 2,
      unitPriceCents: 160,
    });
    expect(fetch).toHaveBeenCalledOnce();
    expect(store.get('checkoff:openprices:3017620422003')).toBeDefined();
  });

  it('retient l’absence de relevé sans rappeler Open Prices', async () => {
    const fetch = prices([]);
    const { redis } = memoryRedis();
    expect(await suggestedPrice('12345670', redis)).toBeNull();
    expect(await suggestedPrice('12345670', redis)).toBeNull();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('ne bloque pas l’ajout quand Open Prices est en panne ou répond mal', async () => {
    const { redis, store } = memoryRedis();
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('fetch failed'));
    expect(await suggestedPrice('12345687', redis)).toBeNull();

    prices([], 503);
    expect(await suggestedPrice('12345687', redis)).toBeNull();

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ unexpected: true }));
    expect(await suggestedPrice('12345687', redis)).toBeNull();
    // Une panne n'est pas mise en cache : le prochain ajout réessaie.
    expect(store.size).toBe(0);
  });

  it('ignore un cache illisible et continue sans Redis', async () => {
    prices([{ currency: 'EUR', price: 2 }]);
    const { redis } = memoryRedis({ 'checkoff:openprices:12345694': '{"autre":1}' });
    expect(await suggestedPrice('12345694', redis)).toEqual({
      priceSamples: 1,
      unitPriceCents: 200,
    });

    const down = {
      client: {
        get: vi.fn().mockRejectedValue(new Error('down')),
        set: vi.fn().mockRejectedValue(new Error('down')),
      },
    } as unknown as SharedRedis;
    expect(await suggestedPrice('12345694', down)).toEqual({
      priceSamples: 1,
      unitPriceCents: 200,
    });
  });

  it('assemble prix et TVA pour une fiche', async () => {
    prices([{ currency: 'EUR', price: 3.49 }]);
    const { redis } = memoryRedis();
    expect(
      await pricingFor('3017620422003', { categories_tags: ['en:chocolates'] }, redis),
    ).toEqual({ priceSamples: 1, unitPriceCents: 349, vatRateBps: 2000, vatReason: 'chocolat' });

    vi.restoreAllMocks();
    prices([]);
    expect(await pricingFor('12345601', null, memoryRedis().redis)).toEqual({
      priceSamples: 0,
      unitPriceCents: null,
      vatRateBps: null,
      vatReason: null,
    });
  });
});
