import PDFDocument from 'pdfkit';

import type { ClosingReport, RegisterReport } from '@checkoff/contracts';

import { money, percent, ticketTimestamp } from './formatting.js';

const businessDay = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'full', timeZone: 'UTC' });

/** Journée du magasin en toutes lettres : la date AAAA-MM-JJ est lue telle quelle, sans fuseau. */
export function closingDay(businessDate: string): string {
  return businessDay.format(new Date(`${businessDate}T00:00:00Z`));
}

type Totals = Omit<ClosingReport, 'businessDate'>;

/** PDF A4 d'un rapport : en-tête propre au rapport, puis chiffre d'affaires, TVA et modes. */
function renderReport(heading: string[], report: Totals): PDFKit.PDFDocument {
  const document = new PDFDocument({ margin: 48, size: 'A4' });
  document.fontSize(20).text('Clôture de caisse');
  document.moveDown(0.3).fontSize(12);
  for (const line of heading) document.text(line);
  document.moveDown();
  document.text(`Ventes encaissées : ${report.salesCount}`);
  document.text(`Articles vendus : ${report.itemCount}`);
  document.moveDown();
  document.text(`Total HT : ${money(report.netCents)}`);
  for (const tax of report.vatBreakdown)
    document.text(`TVA ${percent(tax.rateBps)} : ${money(tax.amountCents)}`);
  document.text(`Total TVA : ${money(report.vatCents)}`);
  document.font('Helvetica-Bold').text(`Total TTC : ${money(report.totalCents)}`);
  document.font('Helvetica').moveDown();
  document.text(`Espèces : ${money(report.byMethod.cash)}`);
  document.text(`Carte (simulation) : ${money(report.byMethod.card)}`);
  document.moveDown().fontSize(9).fillColor('#555').text(`Calculé le ${report.generatedAt} (UTC)`);
  document.end();
  return document;
}

/** Rapport de la journée du magasin, toutes caisses confondues. */
export function renderClosingReport(report: ClosingReport, storeName: string): PDFKit.PDFDocument {
  return renderReport([storeName, closingDay(report.businessDate)], report);
}

/** Rapport d'une caisse : son caissier et sa période, à l'heure du magasin. */
export function renderRegisterReport(
  report: RegisterReport,
  storeName: string,
): PDFKit.PDFDocument {
  return renderReport(
    [
      storeName,
      `Caisse de ${report.cashier}`,
      `Du ${ticketTimestamp(report.openedAt)} au ${ticketTimestamp(report.closedAt)}`,
    ],
    report,
  );
}
