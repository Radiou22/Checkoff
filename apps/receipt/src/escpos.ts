import type { Receipt } from '@checkoff/contracts';

import { lineQuantity, money, percent, ticketTimestamp } from './formatting.js';

/**
 * Ticket de caisse au format ESC/POS, le langage des imprimantes thermiques : papier de 80 mm,
 * police A de 48 caractères par ligne, page de code PC858 (Europe de l'Ouest avec l'euro), coupe
 * partielle à la fin. Le texte est le même que celui du ticket PDF.
 */
export const columns = 48;

const escape = 0x1b;
const group = 0x1d;
const commands = {
  bold: (on: boolean) => [escape, 0x45, on ? 1 : 0],
  center: (on: boolean) => [escape, 0x61, on ? 1 : 0],
  // Avance de 4 lignes puis coupe partielle : le ticket reste tenu par un point.
  cut: [group, 0x56, 66, 4],
  init: [escape, 0x40],
  large: (on: boolean) => [group, 0x21, on ? 0x11 : 0],
  pc858: [escape, 0x74, 19],
};

// PC858 : caractères accentués du français et symboles utiles au ticket, au-delà de l'ASCII.
const pc858 = new Map<string, number>(
  Object.entries({
    '°': 0xf8,
    '×': 0x9e,
    '€': 0xd5,
    À: 0xb7,
    à: 0x85,
    Â: 0xb6,
    â: 0x83,
    ä: 0x84,
    Ç: 0x80,
    ç: 0x87,
    É: 0x90,
    é: 0x82,
    È: 0xd4,
    è: 0x8a,
    Ê: 0xd2,
    ê: 0x88,
    Ë: 0xd3,
    ë: 0x89,
    Î: 0xd7,
    î: 0x8c,
    Ï: 0xd8,
    ï: 0x8b,
    Ô: 0xe2,
    ô: 0x93,
    ö: 0x94,
    Ù: 0xeb,
    ù: 0x97,
    Û: 0xea,
    û: 0x96,
    Ü: 0x9a,
    ü: 0x81,
  }),
);
const replacements = new Map(
  Object.entries({ ' ': ' ', ' ': ' ', '–': '-', '—': '-', '…': '...', '’': "'" }),
);

/** Texte encodé en PC858 ; un caractère que l'imprimante ne sait pas afficher devient « ? ». */
export function encode(text: string): number[] {
  const bytes: number[] = [];
  for (const character of text.normalize('NFC')) {
    const plain = replacements.get(character) ?? character;
    for (const part of plain) {
      const code = part.codePointAt(0) ?? 0x3f;
      if (code >= 0x20 && code < 0x7f) bytes.push(code);
      else bytes.push(pc858.get(part) ?? 0x3f);
    }
  }
  return bytes;
}

/** Découpe un libellé en lignes d'au plus `width` caractères, sur les espaces si possible. */
export function wrap(text: string, width = columns): string[] {
  const lines: string[] = [];
  let current = '';
  for (const word of text.split(/\s+/u).filter(Boolean)) {
    let rest = word;
    while (rest.length > width) {
      if (current) lines.push(current);
      lines.push(rest.slice(0, width));
      current = '';
      rest = rest.slice(width);
    }
    if (!current) current = rest;
    else if (current.length + 1 + rest.length <= width) current += ' ' + rest;
    else {
      lines.push(current);
      current = rest;
    }
  }
  if (current || lines.length === 0) lines.push(current);
  return lines;
}

/** Libellé à gauche, montant à droite ; un libellé trop long passe sur les lignes du dessus. */
export function row(label: string, amount: string, width = columns): string[] {
  // Montant trop long pour partager la ligne (référence de paiement) : il passe dessous.
  if (amount.length > width / 2) return [...wrap(label, width), ...wrap(amount, width)];
  const room = Math.max(1, width - amount.length - 1);
  const lines = wrap(label, room);
  const last = lines.pop() ?? '';
  return [...lines, last + ' '.repeat(Math.max(1, width - last.length - amount.length)) + amount];
}

class Ticket {
  readonly bytes: number[] = [...commands.init, ...commands.pc858];

  command(...codes: number[][]): this {
    for (const code of codes) this.bytes.push(...code);
    return this;
  }

  line(text = ''): this {
    this.bytes.push(...encode(text), 0x0a);
    return this;
  }

  lines(texts: readonly string[]): this {
    for (const text of texts) this.line(text);
    return this;
  }

  rule(): this {
    return this.line('-'.repeat(columns));
  }
}

function header(ticket: Ticket, { sale, seller }: Receipt, duplicate: boolean): void {
  // En double largeur, la ligne ne compte plus que la moitié des caractères.
  ticket
    .command(commands.center(true), commands.bold(true), commands.large(true))
    .lines(wrap(seller.name, columns / 2))
    .command(commands.large(false), commands.bold(false));
  if (seller.address) ticket.lines(wrap(seller.address));
  if (seller.taxId) ticket.line(`Identifiant fiscal : ${seller.taxId}`);
  ticket.rule().command(commands.bold(true)).line('Ticket de caisse').command(commands.bold(false));
  // Réimpression : un double reste possible après une panne, il doit se voir.
  if (duplicate)
    ticket
      .command(commands.bold(true), commands.large(true))
      .line('DUPLICATA')
      .command(commands.large(false), commands.bold(false));
  if (sale.paidAt) ticket.line(ticketTimestamp(sale.paidAt));
  ticket.line(sale.id).command(commands.center(false)).rule();
}

function payment(sale: Receipt['sale']): [string, string][] {
  const { payment: paid } = sale;
  const rows: [string, string][] =
    paid?.method === 'cash'
      ? [
          ['Espèces reçues', money(paid.tenderedCents)],
          ['Monnaie rendue', money(paid.changeCents)],
        ]
      : [['Carte (simulation)', money(sale.totals.totalCents)]];
  if (paid?.reference) rows.push(['Référence', paid.reference]);
  return rows;
}

export function renderTicketEscPos(document: Receipt, duplicate = false): Buffer {
  const { sale } = document;
  const ticket = new Ticket();
  header(ticket, document, duplicate);

  for (const item of sale.lines) {
    ticket
      .command(commands.bold(true))
      .lines(wrap(item.name))
      .command(commands.bold(false))
      .lines(row(lineQuantity(item), money(item.totalCents)));
  }

  ticket
    .rule()
    .command(commands.bold(true))
    .lines(row('Total TTC', money(sale.totals.totalCents)))
    .command(commands.bold(false))
    .lines(row('Total HT', money(sale.totals.netCents)));
  for (const tax of sale.totals.vatBreakdown)
    ticket.lines(row(`TVA ${percent(tax.rateBps)}`, money(tax.amountCents)));
  ticket.rule();
  for (const [label, amount] of payment(sale)) ticket.lines(row(label, amount));

  ticket
    .command(commands.center(true))
    .line()
    .line('Merci de votre visite')
    .command(commands.center(false), commands.cut);
  return Buffer.from(ticket.bytes);
}
