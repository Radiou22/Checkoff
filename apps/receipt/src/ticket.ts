import PDFDocument from 'pdfkit';

import type { Receipt } from '@checkoff/contracts';

import { money, percent, ticketTimestamp } from './formatting.js';

const paperWidth = (80 * 72) / 25.4;
const margin = 12;
const contentWidth = paperWidth - 2 * margin;
const maxPageHeight = 760;

interface Block {
  draw: (top: number) => void;
  height: number;
}

interface TextStyle {
  align?: 'center' | 'left' | 'right';
  bold?: boolean;
  gap?: number;
  left?: number;
  size?: number;
  width?: number;
}

function text(document: PDFKit.PDFDocument, label: string, style: TextStyle = {}): Block {
  const {
    align = 'left',
    bold = false,
    gap = 2,
    left = margin,
    size = 9,
    width = contentWidth,
  } = style;
  const font = bold ? 'Helvetica-Bold' : 'Helvetica';
  const options = { align, width };
  const height = document.font(font).fontSize(size).heightOfString(label, options) + gap;

  return {
    draw(top) {
      document.font(font).fontSize(size).text(label, left, top, options);
    },
    height,
  };
}

function columns(document: PDFKit.PDFDocument, label: string, amount: string, bold = false): Block {
  const size = bold ? 12 : 9;
  // La colonne de droite s'élargit pour une valeur longue (référence de paiement) au lieu de la couper.
  const measured = document
    .font(bold ? 'Helvetica-Bold' : 'Helvetica')
    .fontSize(size)
    .widthOfString(amount);
  const amountWidth = Math.max(80, Math.ceil(measured) + 1);
  const left = text(document, label, { bold, size, width: contentWidth - amountWidth - 6 });
  const right = text(document, amount, {
    align: 'right',
    bold,
    left: paperWidth - margin - amountWidth,
    size,
    width: amountWidth,
  });

  return {
    draw(top) {
      left.draw(top);
      right.draw(top);
    },
    height: Math.max(left.height, right.height),
  };
}

function rule(document: PDFKit.PDFDocument): Block {
  return {
    draw(top) {
      document.save().lineWidth(0.65).strokeColor('#555555').dash(2, { space: 2 });
      document
        .moveTo(margin, top + 6)
        .lineTo(paperWidth - margin, top + 6)
        .stroke()
        .restore();
    },
    height: 13,
  };
}

function stack(blocks: Block[], gap = 0): Block {
  return {
    draw(top) {
      let position = top;
      for (const block of blocks) {
        block.draw(position);
        position += block.height;
      }
    },
    height: blocks.reduce((sum, block) => sum + block.height, gap),
  };
}

function header(
  document: PDFKit.PDFDocument,
  seller: Receipt['seller'],
  sale: Receipt['sale'],
): Block {
  const centered = { align: 'center' } as const;
  const blocks: Block[] = [];

  if (seller.logo) {
    const logo = Buffer.from(seller.logo, 'base64');
    blocks.push({
      draw(top) {
        document.image(logo, (paperWidth - 140) / 2, top, {
          align: 'center',
          fit: [140, 44],
          valign: 'center',
        });
      },
      height: 49,
    });
  }

  blocks.push(text(document, seller.name, { ...centered, bold: true, gap: 4, size: 15 }));
  if (seller.address) blocks.push(text(document, seller.address, centered));
  if (seller.taxId) blocks.push(text(document, `Identifiant fiscal : ${seller.taxId}`, centered));

  blocks.push(
    rule(document),
    text(document, 'Ticket de caisse', { ...centered, bold: true, size: 11 }),
  );
  if (sale.paidAt) blocks.push(text(document, ticketTimestamp(sale.paidAt), centered));
  blocks.push(text(document, sale.id, { ...centered, size: 8 }), rule(document));

  return stack(blocks);
}

function totals(document: PDFKit.PDFDocument, sale: Receipt['sale']): Block[] {
  const payment = sale.payment;
  const blocks = [
    stack([rule(document), columns(document, 'Total TTC', money(sale.totals.totalCents), true)]),
    columns(document, 'Total HT', money(sale.totals.netCents)),
    ...sale.totals.vatBreakdown.map((tax) =>
      columns(document, `TVA ${percent(tax.rateBps)}`, money(tax.amountCents)),
    ),
  ];
  const footer = [rule(document)];

  if (payment?.method === 'cash') {
    footer.push(
      columns(document, 'Espèces reçues', money(payment.tenderedCents)),
      columns(document, 'Monnaie rendue', money(payment.changeCents)),
    );
  } else {
    footer.push(columns(document, 'Carte (simulation)', money(sale.totals.totalCents)));
  }
  if (payment?.reference) footer.push(columns(document, 'Référence', payment.reference));

  footer.push(text(document, 'Merci de votre visite', { align: 'center', gap: 0 }));
  blocks.push(stack(footer));
  return blocks;
}

export function renderTicket({ sale, seller }: Receipt): PDFKit.PDFDocument {
  const document = new PDFDocument({
    autoFirstPage: false,
    info: { Title: 'Ticket de caisse' },
    margin: 0,
  });
  const lines = sale.lines.map((line) =>
    stack(
      [
        text(document, line.name, { bold: true, gap: 1 }),
        columns(
          document,
          `${line.quantity} × ${money(line.unitPriceCents)}`,
          money(line.totalCents),
        ),
      ],
      3,
    ),
  );
  const blocks = [header(document, seller, sale), ...lines, ...totals(document, sale)];
  const continued = stack([
    text(document, 'Ticket de caisse (suite)', { align: 'center', bold: true, size: 11 }),
    text(document, sale.id, { align: 'center', size: 8 }),
    rule(document),
  ]);

  let page: Block[] = [];
  let height = 2 * margin;

  function printPage(): void {
    document.addPage({ margin: 0, size: [paperWidth, height] });
    stack(page).draw(margin);
  }

  for (const block of blocks) {
    if (page.length > 0 && height + block.height > maxPageHeight) {
      printPage();
      page = [continued];
      height = continued.height + 2 * margin;
    }

    page.push(block);
    height += block.height;
  }

  printPage();
  document.end();
  return document;
}
