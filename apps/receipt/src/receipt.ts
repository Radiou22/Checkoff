import type { OnModuleDestroy } from '@nestjs/common';
import {
  BadGatewayException,
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Injectable,
  Module,
  Post,
  StreamableFile,
  UnauthorizedException,
} from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { timingSafeEqual } from 'node:crypto';
import nodemailer from 'nodemailer';
import PDFDocument from 'pdfkit';

import type { Receipt } from '@checkoff/contracts';
import {
  closingReportEmail,
  escposTicket,
  loyaltyCardDocument,
  receipt,
  receiptEmail,
  registerReportEmail,
} from '@checkoff/contracts';
import { businessDateOf, instanceId, required } from '@checkoff/infra';

import { closingDay, renderClosingReport, renderRegisterReport } from './closing.js';
import { renderTicketEscPos } from './escpos.js';
import { lineQuantity, money, percent } from './formatting.js';
import { renderLoyaltyCard } from './loyalty-card.js';
import { renderTicket } from './ticket.js';

export function render({ invoice, sale, seller, type }: Receipt): PDFKit.PDFDocument {
  if (type === 'ticket') return renderTicket({ invoice, sale, seller, type });

  const document = new PDFDocument({ margin: 48, size: 'A4' });
  document.fontSize(22).text(`Facture ${invoice?.number}`);
  document.moveDown(0.5).fontSize(11).text(seller.name);
  if (seller.address) document.text(seller.address);
  if (seller.taxId) document.text(`Identifiant fiscal : ${seller.taxId}`);
  document.text(`Vente : ${sale.id}`).text(`Paiement (UTC) : ${sale.paidAt}`);
  if (invoice)
    document
      .moveDown()
      .text(`Émission : ${invoice.issuedAt.slice(0, 10)}`)
      .text('Facturé à')
      .text(invoice.name)
      .text(invoice.address);
  document.moveDown();
  for (const line of sale.lines) {
    if (document.y > 710) document.addPage();
    document.font('Helvetica-Bold').text(line.name);
    document
      .font('Helvetica')
      .text(
        `${line.gencod}  |  ${lineQuantity(line)}  |  TVA ${percent(line.vatRateBps)}  |  ${money(line.totalCents)}`,
      );
    document.moveDown(0.4);
  }
  if (document.y > 650) document.addPage();
  document.moveDown().text(`Total HT : ${money(sale.totals.netCents)}`);
  for (const tax of sale.totals.vatBreakdown)
    document.text(`TVA ${percent(tax.rateBps)} : ${money(tax.amountCents)}`);
  document.font('Helvetica-Bold').text(`Total TTC : ${money(sale.totals.totalCents)}`);
  document
    .font('Helvetica')
    .text(
      sale.payment?.method === 'cash'
        ? `Espèces · Monnaie rendue : ${money(sale.payment.changeCents)}`
        : 'Carte (simulation)',
    );
  if (sale.payment?.reference) document.text(`Référence de paiement : ${sale.payment.reference}`);
  document.end();
  return document;
}

export function smtpTransport() {
  const url = new URL(required('SMTP_URL'));
  if (url.protocol !== 'smtp:' && url.protocol !== 'smtps:')
    throw new Error('SMTP_URL doit utiliser smtp ou smtps.');
  const secure = url.protocol === 'smtps:';
  return nodemailer.createTransport({
    auth: url.username
      ? { pass: decodeURIComponent(url.password), user: decodeURIComponent(url.username) }
      : undefined,
    connectionTimeout: 5000,
    disableFileAccess: true,
    disableUrlAccess: true,
    greetingTimeout: 5000,
    host: url.hostname,
    port: Number(url.port || (secure ? 465 : 587)),
    requireTLS: process.env.SMTP_REQUIRE_TLS === '1',
    secure,
    socketTimeout: 10_000,
  });
}

async function pdfBuffer(document: PDFKit.PDFDocument): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of document) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/**
 * Envoi SMTP des justificatifs : le service receipt rend le PDF et l'envoie au client. Le job
 * runner garde la file BullMQ, les nouvelles tentatives et le suivi des envois.
 */
@Injectable()
export class ReceiptMailer implements OnModuleDestroy {
  private readonly from = required('MAIL_FROM');
  private readonly transport = smtpTransport();

  onModuleDestroy(): void {
    this.transport.close();
  }

  async send(input: unknown): Promise<{ accepted: true }> {
    const parsed = receiptEmail.safeParse(input);
    if (!parsed.success || !parsed.data.receipt.sale.payment)
      throw new BadRequestException('Envoi invalide.');
    const { messageId, receipt: document, to } = parsed.data;
    return this.mail({
      filename: `${document.type}-${document.sale.id}.pdf`,
      messageId,
      pdf: render(document),
      subject: document.type === 'ticket' ? 'Votre ticket de caisse' : 'Votre facture',
      text: 'Votre document Checkoff est en pièce jointe.',
      to,
    });
  }

  /** Rapport de clôture d'une journée, envoyé à la direction du magasin. */
  async sendClosingReport(input: unknown): Promise<{ accepted: true }> {
    const parsed = closingReportEmail.safeParse(input);
    if (!parsed.success) throw new BadRequestException('Rapport invalide.');
    const { messageId, report, storeName, to } = parsed.data;
    return this.mail({
      filename: `cloture-${report.businessDate}.pdf`,
      messageId,
      pdf: renderClosingReport(report, storeName),
      subject: `Clôture de caisse du ${closingDay(report.businessDate)}`,
      text: `Le rapport de clôture de ${storeName} est en pièce jointe.`,
      to,
    });
  }

  /** Rapport d'une caisse clôturée par son caissier, envoyé à la direction du magasin. */
  async sendRegisterReport(input: unknown): Promise<{ accepted: true }> {
    const parsed = registerReportEmail.safeParse(input);
    if (!parsed.success) throw new BadRequestException('Rapport invalide.');
    const { messageId, report, storeName, to } = parsed.data;
    return this.mail({
      filename: `cloture-caisse-${report.id}.pdf`,
      messageId,
      pdf: renderRegisterReport(report, storeName),
      subject: `Clôture de la caisse de ${report.cashier} du ${closingDay(businessDateOf(Date.parse(report.closedAt)))}`,
      text: `Le rapport de clôture de la caisse de ${report.cashier} (${storeName}) est en pièce jointe.`,
      to,
    });
  }

  private async mail(message: {
    filename: string;
    messageId: string;
    pdf: PDFKit.PDFDocument;
    subject: string;
    text: string;
    to: string;
  }): Promise<{ accepted: true }> {
    const content = await pdfBuffer(message.pdf);
    const info = await this.transport
      .sendMail({
        attachments: [{ content, contentType: 'application/pdf', filename: message.filename }],
        from: this.from,
        // Message-ID stable pour toutes les tentatives d'un même envoi.
        messageId: message.messageId,
        subject: message.subject,
        text: message.text,
        to: { address: message.to, name: '' },
      })
      .catch(() => null);
    if (!info?.accepted.length)
      throw new BadGatewayException('Le serveur de messagerie a refusé ou interrompu l’envoi.');
    return { accepted: true };
  }
}

@Controller()
class ReceiptController {
  private readonly secret = Buffer.from(required('INTERNAL_TOKEN', 32));

  constructor(private readonly mailer: ReceiptMailer) {}

  @HttpCode(200)
  @Post('internal/reports/closing/email')
  closingReport(
    @Headers('x-checkoff-internal') token: string | undefined,
    @Body() payload: unknown,
  ) {
    this.authorize(token);
    return this.mailer.sendClosingReport(payload);
  }

  @HttpCode(200)
  @Post('internal/receipt/email')
  email(@Headers('x-checkoff-internal') token: string | undefined, @Body() payload: unknown) {
    this.authorize(token);
    return this.mailer.send(payload);
  }

  /** Ticket au format ESC/POS, pour l'imprimante thermique d'un poste de caisse. */
  @HttpCode(200)
  @Post('internal/receipt/escpos')
  escpos(@Headers('x-checkoff-internal') token: string | undefined, @Body() payload: unknown) {
    this.authorize(token);
    const parsed = escposTicket.safeParse(payload);
    if (!parsed.success) throw new BadRequestException('Ticket invalide.');
    const { duplicate, receipt: document } = parsed.data;
    if (document.type !== 'ticket' || !document.sale.paidAt || !document.sale.payment)
      throw new BadRequestException('Ticket invalide.');
    return new StreamableFile(renderTicketEscPos(document, duplicate), {
      type: 'application/octet-stream',
    });
  }

  @HttpCode(200)
  @Post('internal/receipt')
  generate(@Headers('x-checkoff-internal') token: string | undefined, @Body() payload: unknown) {
    this.authorize(token);
    const parsed = receipt.safeParse(payload);
    if (
      !parsed.success ||
      !parsed.data.sale.paidAt ||
      !parsed.data.sale.payment ||
      (parsed.data.type === 'invoice' && parsed.data.invoice?.saleId !== parsed.data.sale.id)
    )
      throw new BadRequestException('Justificatif invalide.');
    const { sale, type } = parsed.data;
    return new StreamableFile(render(parsed.data), {
      disposition: `attachment; filename="${type}-${sale.id}.pdf"`,
      type: 'application/pdf',
    });
  }

  @Get('health')
  health() {
    return { instance: instanceId(), service: 'receipt', status: 'ok' };
  }

  @HttpCode(200)
  @Post('internal/loyalty-card')
  loyaltyCard(@Headers('x-checkoff-internal') token: string | undefined, @Body() payload: unknown) {
    this.authorize(token);
    const parsed = loyaltyCardDocument.safeParse(payload);
    if (!parsed.success) throw new BadRequestException('Carte de fidélité invalide.');

    return new StreamableFile(renderLoyaltyCard(parsed.data), { type: 'application/pdf' });
  }

  @HttpCode(200)
  @Post('internal/reports/register/email')
  registerReport(
    @Headers('x-checkoff-internal') token: string | undefined,
    @Body() payload: unknown,
  ) {
    this.authorize(token);
    return this.mailer.sendRegisterReport(payload);
  }

  private authorize(token: string | undefined): void {
    const received = Buffer.from(token ?? '');
    if (received.length !== this.secret.length || !timingSafeEqual(received, this.secret))
      throw new UnauthorizedException();
  }
}

@Module({ controllers: [ReceiptController], providers: [ReceiptMailer] })
export class ReceiptModule {}

/** Corps JSON limité et en-têtes neutres : partagé par le démarrage et les tests. */
export function configureReceipt(app: NestExpressApplication): void {
  app.useBodyParser('json', { limit: '512kb' });
  app.disable('x-powered-by');
}
