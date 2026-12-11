import { describe, expect, it } from 'vitest';

import type { Receipt } from '@checkoff/contracts';
import { calculate } from '@checkoff/contracts';

import { columns, encode, renderTicketEscPos, row, wrap } from './escpos.js';

const paidAt = '2026-12-07T10:00:00.000Z';

function receipt(method: 'card' | 'cash', seller: Partial<Receipt['seller']> = {}): Receipt {
  const priced = calculate([
    {
      brand: 'Ferrero',
      category: 'Pâtes à tartiner',
      gencod: '3017620422003',
      name: 'Pâte à tartiner aux noisettes et au cacao, pot familial très gourmand',
      quantity: 2,
      unitPriceCents: 385,
      vatRateBps: 550,
    },
    {
      brand: 'Vrac',
      category: 'Légumes',
      gencod: '2000000000022',
      name: 'Tomates grappe',
      quantity: 742,
      soldByWeight: true,
      unitPriceCents: 399,
      vatRateBps: 550,
    },
  ]);
  return {
    invoice: null,
    sale: {
      ...priced,
      cashierId: 'de305d54-75b4-431b-adb2-eb6b9e546014',
      createdAt: paidAt,
      id: '6e17c002-fd9d-4271-8204-a19aad5813bc',
      loyaltyCode: null,
      paidAt,
      payment: {
        amountCents: priced.totals.totalCents,
        changeCents: method === 'cash' ? 534 : 0,
        method,
        processedAt: paidAt,
        reference: method === 'card' ? 'PAY-0123456789AB-EXTRA-LONGUE-REFERENCE-123' : null,
        tenderedCents: method === 'cash' ? 2000 : priced.totals.totalCents,
      },
      pendingPayment: null,
      status: 'paid',
    },
    seller: { address: null, name: 'Épicerie Checkoff', taxId: null, ...seller },
    type: 'ticket',
  };
}

/** Lignes de texte du ticket, commandes ESC/POS retirées, décodées depuis PC858. */
function text(bytes: Buffer): string[] {
  const decoded = new Map(
    ['é', 'à', 'ç', 'è', 'ù', 'É', '×', '€'].map((character) => [encode(character)[0], character]),
  );
  const output: string[] = [];
  let current = '';
  for (let index = 0; index < bytes.length; index += 1) {
    const value = bytes[index] ?? 0;
    switch (value) {
      case 0x0a: {
        output.push(current);
        current = '';
        break;
      }
      case 0x1b: {
        index += bytes[index + 1] === 0x40 ? 1 : 2;
        break;
      }
      case 0x1d: {
        index += bytes[index + 1] === 0x56 ? 3 : 2;
        break;
      }
      default: {
        current += value < 0x80 ? String.fromCodePoint(value) : (decoded.get(value) ?? '?');
      }
    }
  }
  return output;
}

describe('encodage PC858', () => {
  it('garde l’ASCII et les accents français, remplace le reste', () => {
    expect(encode('Ab1 ')).toEqual([0x41, 0x62, 0x31, 0x20]);
    expect(encode('éÉàç€×')).toEqual([0x82, 0x90, 0x85, 0x87, 0xd5, 0x9e]);
    expect(encode('l’été …')).toEqual([...encode("l'été "), 0x2e, 0x2e, 0x2e]);
    expect(encode('日\t')).toEqual([0x3f, 0x3f]);
  });
});

describe('mise en page sur 48 colonnes', () => {
  it('coupe un libellé sur les espaces, et un mot trop long à la largeur', () => {
    expect(wrap('un deux trois', 8)).toEqual(['un deux', 'trois']);
    expect(wrap('abcdefghij', 4)).toEqual(['abcd', 'efgh', 'ij']);
    expect(wrap('ab abcdefghij', 4)).toEqual(['ab', 'abcd', 'efgh', 'ij']);
    expect(wrap('')).toEqual(['']);
  });

  it('aligne le montant à droite et passe un montant trop long dessous', () => {
    expect(row('Total', '9,99 EUR', 20)).toEqual(['Total       9,99 EUR']);
    expect(row('Libellé assez long', '9,99 EUR', 20)).toEqual(['Libellé', 'assez long  9,99 EUR']);
    expect(row('Référence', 'PAY-0123456789AB-LONGUE', 20)).toEqual([
      'Référence',
      'PAY-0123456789AB-LON',
      'GUE',
    ]);
  });
});

describe('ticket ESC/POS', () => {
  it('initialise l’imprimante en PC858, imprime le ticket et coupe le papier', () => {
    const bytes = renderTicketEscPos(
      receipt('cash', { address: '1 place du Marché', taxId: 'FR00' }),
    );
    expect([...bytes.subarray(0, 5)]).toEqual([0x1b, 0x40, 0x1b, 0x74, 19]);
    expect([...bytes.subarray(-4)]).toEqual([0x1d, 0x56, 66, 4]);

    const lines = text(bytes);
    expect(lines.every((line) => line.length <= columns)).toBe(true);
    expect(lines).toEqual(
      expect.arrayContaining([
        'Épicerie Checkoff',
        '1 place du Marché',
        'Identifiant fiscal : FR00',
        'Ticket de caisse',
        'Tomates grappe',
        'Merci de votre visite',
      ]),
    );
    expect(
      lines.find((line) => line.startsWith('0,742 kg × 3,99 EUR/kg'))?.endsWith('2,96 EUR'),
    ).toBe(true);
    expect(lines.find((line) => line.startsWith('Monnaie rendue'))?.endsWith('5,34 EUR')).toBe(
      true,
    );
    expect(lines.find((line) => line.startsWith('TVA 5,5 %'))).toBeDefined();
  });

  it('imprime le paiement par carte et sa référence, sans adresse ni identifiant fiscal', () => {
    const lines = text(renderTicketEscPos(receipt('card')));
    expect(lines.some((line) => line.startsWith('Carte (simulation)'))).toBe(true);
    expect(lines).toContain('Référence');
    expect(lines.some((line) => line.startsWith('Identifiant fiscal'))).toBe(false);
    expect(lines.every((line) => line.length <= columns)).toBe(true);
    expect(lines).not.toContain('DUPLICATA');
  });

  it('marque une réimpression DUPLICATA sous le titre', () => {
    const lines = text(renderTicketEscPos(receipt('card'), true));
    expect(lines.indexOf('DUPLICATA')).toBe(lines.indexOf('Ticket de caisse') + 1);
  });
});
