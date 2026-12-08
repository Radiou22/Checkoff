import { gencod } from '@checkoff/contracts';

export function productCode(input: string): null | string {
  const value = input.trim();
  if (gencod.safeParse(value).success) return value;

  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;

    if (url.hostname === 'openfoodfacts.org' || url.hostname.endsWith('.openfoodfacts.org')) {
      const code = /^\/(?:product|produit)\/(\d{8,14})(?:\/|$)/u.exec(url.pathname)?.[1];
      if (code) return code;
    }

    const gtin = /\/01\/(\d{14})(?:\/|$)/u.exec(url.pathname)?.[1];
    if (!gtin) return null;

    // GS1 complète le GTIN sur 14 chiffres. Retrouve la forme EAN utilisée en caisse.
    const digits = gtin.replace(/^0+/u, '');
    return digits.padStart(digits.length <= 8 ? 8 : 13, '0');
  } catch {
    return null;
  }
}
