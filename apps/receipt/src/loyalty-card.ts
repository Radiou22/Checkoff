import PDFDocument from 'pdfkit';

import type { LoyaltyCardDocument } from '@checkoff/contracts';

// Motifs Interleaved 2 of 5 : les barres du premier chiffre alternent avec les espaces du second.
const digitWidths = [
  [1, 1, 3, 3, 1],
  [3, 1, 1, 1, 3],
  [1, 3, 1, 1, 3],
  [3, 3, 1, 1, 1],
  [1, 1, 3, 1, 3],
  [3, 1, 3, 1, 1],
  [1, 3, 3, 1, 1],
  [1, 1, 1, 3, 3],
  [3, 1, 1, 3, 1],
  [1, 3, 1, 3, 1],
] as const;

function barcodeWidths(code: string): number[] {
  const widths = [1, 1, 1, 1];

  for (let index = 0; index < code.length; index += 2) {
    const bars = digitWidths[Number(code[index])];
    const spaces = digitWidths[Number(code[index + 1])];
    if (!bars || !spaces) throw new Error('Code-barres de fidélité invalide.');

    for (const column of [0, 1, 2, 3, 4] as const) {
      widths.push(bars[column], spaces[column]);
    }
  }

  widths.push(3, 1, 1);
  return widths;
}

export function renderLoyaltyCard({ code, firstName, lastName }: LoyaltyCardDocument) {
  const document = new PDFDocument({
    autoFirstPage: false,
    info: { Title: 'Carte de fidélité' },
  });
  const pageWidth = 243;
  const margin = 14;
  const nameTop = 42;
  const textWidth = pageWidth - 2 * margin;
  const centered = { align: 'center', width: textWidth } as const;
  const customer = `${firstName} ${lastName}`;
  const nameHeight = document.font('Helvetica').fontSize(14).heightOfString(customer, centered);

  const widths = barcodeWidths(code);
  const height = 42;
  const barcodeWidth = widths.reduce((total, width) => total + width, 0);
  const top = nameTop + nameHeight + 10;
  const codeTop = top + height + 8;
  const pageHeight = Math.max(153, codeTop + 18 + margin);
  let left = (pageWidth - barcodeWidth) / 2;

  document.addPage({ margin, size: [pageWidth, pageHeight] });
  document.font('Helvetica-Bold').fontSize(18).text('Carte de fidélité', margin, margin, centered);
  document.font('Helvetica').fontSize(14).text(customer, margin, nameTop, centered);

  for (const [index, width] of widths.entries()) {
    if (index % 2 === 0) document.rect(left, top, width, height).fill();
    left += width;
  }

  document.text(code, margin, codeTop, centered);
  document.end();
  return document;
}
