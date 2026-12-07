import { describe, expect, it } from 'vitest';

import { DomainError } from '@checkoff/contracts';

import { decodeProduct } from './open-food-facts.js';

function errorCode(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error instanceof DomainError ? error.code : error;
  }
  return null;
}

describe('fiches Open Food Facts', () => {
  it('privilégie le français, conserve le conditionnement et garde les données de la fiche', () => {
    const product = {
      allergens_tags: ['en:milk'],
      brands: 'Ferrero',
      categories: 'Breakfast, Spreads ',
      product_name: 'Spread',
      product_name_fr: '  Pâte  à tartiner ',
      quantity: '400 g',
    };
    const result = decodeProduct({ code: '03017620422003', product, status: 1 }, '3017620422003');
    expect(result).toMatchObject({
      brand: 'Ferrero',
      category: 'Spreads',
      details: product,
      name: 'Pâte à tartiner',
      quantity: '400 g',
    });
  });

  it('accepte un libellé générique et garde les champs manquants à null', () => {
    const result = decodeProduct(
      {
        product: { categories_tags: ['en:drinks', 'en:juices'], generic_name: 'Jus' },
        status: 1,
      },
      '3017620422003',
    );
    expect(result).toMatchObject({
      brand: null,
      category: 'en:juices',
      name: 'Jus',
      quantity: null,
    });
  });

  it.each([
    [{ status: 0 }, 'openfoodfacts_product_not_found'],
    [{ product: {}, status: 1 }, 'openfoodfacts_product_incomplete'],
    [
      { code: '0123456789012', product: { product_name: 'Autre' }, status: 1 },
      'openfoodfacts_invalid_response',
    ],
    [null, 'openfoodfacts_invalid_response'],
  ])('distingue les fiches absentes des réponses inexploitables (%j)', (body, error) => {
    expect(errorCode(() => decodeProduct(body, '3017620422003'))).toBe(error);
  });
});
