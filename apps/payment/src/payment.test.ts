import { describe, expect, it } from 'vitest';

import { calculate, paymentInput } from '@checkoff/contracts';

import { cardDecision } from './payment.js';

describe('encaissement', () => {
  it.each([
    [1199, 1199, true],
    [1200, 1199, false],
    [1198, 1199, false],
    [0, 0, true],
  ] as const)(
    'autorise la carte présentée pour %i sur un total de %i : %s',
    (tendered, total, ok) => {
      expect(cardDecision(tendered, total)).toBe(ok);
    },
  );

  it('refuse les montants non entiers, négatifs ou les propriétés imprévues', () => {
    for (const invalid of [
      { method: 'cash', tenderedCents: 1.2 },
      { method: 'cash', tenderedCents: -1 },
      { cardNumber: '1234', method: 'card', tenderedCents: 100 },
    ])
      expect(paymentInput.safeParse(invalid).success).toBe(false);
  });

  it('arrondit le HT à la ligne et ventile la TVA pour plusieurs taux', () => {
    const common = { brand: 'Checkoff', category: 'Test', name: 'Article' };
    const { totals } = calculate([
      { ...common, gencod: '0234567890123', quantity: 1, unitPriceCents: 390, vatRateBps: 550 },
      { ...common, gencod: '0123456789012', quantity: 2, unitPriceCents: 1199, vatRateBps: 2000 },
    ]);
    expect(totals).toEqual({
      currency: 'EUR',
      itemCount: 3,
      netCents: 2368,
      totalCents: 2788,
      vatBreakdown: [
        { amountCents: 20, rateBps: 550 },
        { amountCents: 400, rateBps: 2000 },
      ],
      vatCents: 420,
    });
  });
});
