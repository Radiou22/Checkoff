import { z } from 'zod';

import type { PriceSuggestion } from '@checkoff/contracts';
import type { SharedRedis } from '@checkoff/service';

/**
 * Taux de TVA français déduits des catégories Open Food Facts (`categories_tags`). L'alimentaire
 * est à 5,5 % ; l'alcool, les confiseries, le chocolat (sauf noir et au lait en tablette) et les
 * margarines sont à 20 %. C'est une proposition : la fiche reste modifiable avant l'enregistrement.
 */
const standardRate = [
  ['en:confectioneries', 'confiserie'],
  ['en:candies', 'confiserie'],
  ['en:margarines', 'margarine'],
] as const;
// `en:chocolate-bars` désigne les tablettes chez Open Food Facts, pas les barres chocolatées.
const plainChocolates = new Set(['en:dark-chocolates', 'en:milk-chocolates']);
const chocolateSweets = new Set(['en:chocolate-candies', 'en:filled-chocolates']);

export function vatFor(categories: unknown): null | { rateBps: number; reason: string } {
  if (!Array.isArray(categories)) return null;
  const tags = new Set(categories.filter((tag): tag is string => typeof tag === 'string'));
  if (tags.size === 0) return null;
  if (tags.has('en:alcoholic-beverages')) return { rateBps: 2000, reason: 'boisson alcoolisée' };
  if (tags.has('en:chocolates')) {
    const tablet =
      [...plainChocolates].some((tag) => tags.has(tag)) &&
      ![...chocolateSweets].some((tag) => tags.has(tag));
    return tablet
      ? { rateBps: 550, reason: 'chocolat en tablette' }
      : { rateBps: 2000, reason: 'chocolat' };
  }
  const standard = standardRate.find(([tag]) => tags.has(tag));
  if (standard) return { rateBps: 2000, reason: standard[1] };
  return { rateBps: 550, reason: 'produit alimentaire' };
}

const pricesSchema = z.object({
  items: z.array(
    z.object({
      currency: z.string(),
      price: z.number(),
      price_is_discounted: z.boolean().nullish(),
      price_per: z.string().nullish(),
    }),
  ),
});

/** Médiane en centimes : un relevé isolé, très haut ou très bas, ne la déplace pas. */
export function medianCents(prices: readonly number[]): number {
  const sorted = prices.toSorted((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1
      ? (sorted[middle] ?? 0)
      : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
  return Math.round(median * 100);
}

const cacheSeconds = 86_400;
const cachedSchema = z.object({
  priceSamples: z.int().positive(),
  unitPriceCents: z.int().positive(),
});

/**
 * Prix proposé pour un GENCOD : médiane des 10 derniers relevés en euros d'Open Prices, hors
 * promotions et prix au kilo. Gardé 24 h dans Redis, partagé par les réplicas. Une panne ou une
 * absence de relevé ne bloque jamais l'ajout de l'article : le prix reste alors à saisir.
 */
export async function suggestedPrice(
  barcode: string,
  redis: SharedRedis,
): Promise<null | z.infer<typeof cachedSchema>> {
  const key = `checkoff:openprices:${barcode}`;
  const cached = await redis.client.get(key).catch(() => null);
  if (cached === 'none') return null;
  const remembered = cachedSchema.safeParse(cached ? JSON.parse(cached) : null);
  if (remembered.success) return remembered.data;

  const url = new URL('https://prices.openfoodfacts.org/api/v1/prices');
  url.searchParams.set('product_code', barcode);
  url.searchParams.set('currency', 'EUR');
  url.searchParams.set('order_by', '-date');
  url.searchParams.set('size', '10');
  const response = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'User-Agent':
        process.env.OPEN_FOOD_FACTS_USER_AGENT ||
        'Checkoff/0.1 (https://github.com/Radiou22/Checkoff)',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(4000),
  }).catch(() => null);
  if (!response?.ok) return null;
  const decoded = pricesSchema.safeParse(await response.json().catch(() => null));
  if (!decoded.success) return null;

  const prices = decoded.data.items
    .filter((item) => item.currency === 'EUR' && !item.price_is_discounted && !item.price_per)
    .map((item) => item.price)
    .filter((price) => price >= 0.01 && price < 100_000);
  const suggestion =
    prices.length > 0 ? { priceSamples: prices.length, unitPriceCents: medianCents(prices) } : null;
  await redis.client
    .set(key, suggestion ? JSON.stringify(suggestion) : 'none', 'EX', cacheSeconds)
    .catch(() => null);
  return suggestion;
}

/** Prix et TVA proposés pour une fiche Open Food Facts : jamais bloquant, `null` faute de mieux. */
export async function pricingFor(
  barcode: string,
  details: null | Record<string, unknown>,
  redis: SharedRedis,
): Promise<PriceSuggestion> {
  const vat = vatFor(details?.categories_tags);
  const price = await suggestedPrice(barcode, redis);
  return {
    priceSamples: price?.priceSamples ?? 0,
    unitPriceCents: price?.unitPriceCents ?? null,
    vatRateBps: vat?.rateBps ?? null,
    vatReason: vat?.reason ?? null,
  };
}
