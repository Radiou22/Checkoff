import { Injectable } from '@nestjs/common';

import type { BillingDetails, DocumentType, PaymentInput, Sale, User } from '@checkoff/contracts';
import { calculate, can, DomainError } from '@checkoff/contracts';
import type { SaleRow } from '@checkoff/infra';
import {
  Database,
  deliveryFor,
  readInvoice,
  readReceipt,
  readSale,
  readSaleLines,
  renderReceipt,
  saleColumns,
  saleDetails,
  saleSummaries,
} from '@checkoff/infra';

import { ArticlesClient, PaymentClient, StockClient } from './clients.js';
import { DisplayService } from './display.js';
import { findCard } from './loyalty.js';
import { StoreService } from './store.js';

type Payment = NonNullable<Sale['payment']>;

function conflict(pending?: PaymentInput): DomainError {
  if (!pending) {
    return new DomainError(
      409,
      'payment_attempt_conflict',
      'La vente est déjà payée avec un autre montant ou mode.',
    );
  }
  const amount = (pending.tenderedCents / 100).toFixed(2).replace('.', ',');
  const method = pending.method === 'card' ? 'par carte' : 'en espèces';
  return new DomainError(
    409,
    'payment_attempt_conflict',
    `Un encaissement ${method} de ${amount} € est en cours : relance-le à l’identique pour le terminer.`,
  );
}

function sameRequest(previous: PaymentInput, input: PaymentInput): boolean {
  return previous.method === input.method && previous.tenderedCents === input.tenderedCents;
}

function declined(): DomainError {
  return new DomainError(
    422,
    'payment_declined',
    'Le montant présenté ne permet pas de valider le paiement.',
  );
}

/** Refus confirmés : rien n'a été payé ni sorti du stock, le panier peut de nouveau changer. */
const settledWithoutEffect = new Set(['empty_checkout', 'insufficient_stock', 'payment_declined']);

function open(sale: SaleRow): void {
  if (sale.paidAt)
    throw new DomainError(409, 'checkout_locked', 'La caisse n’est plus modifiable.');
  if (sale.checkoutStartedAt) {
    throw new DomainError(
      409,
      'checkout_in_progress',
      'Encaissement en cours : relance le paiement pour le terminer.',
    );
  }
}

@Injectable()
export class SalesService {
  constructor(
    private readonly db: Database,
    private readonly store: StoreService,
    private readonly articles: ArticlesClient,
    private readonly payments: PaymentClient,
    private readonly stock: StockClient,
    private readonly displays: DisplayService,
  ) {}

  async create(actor: User): Promise<Sale> {
    return this.shown(
      await this.db.transaction(async (tx) => {
        const {
          rows: [row],
        } = await tx.query<{ id: string }>(
          'INSERT INTO sales (cashier_id) VALUES ($1) RETURNING id',
          [actor.id],
        );
        if (!row) throw new Error('Sale was not created.');
        return saleDetails(tx, await readSale(tx, row.id, actor));
      }),
    );
  }

  async delivery(id: string, type: DocumentType, actor: User) {
    await readSale(this.db.pool, id, actor);
    return deliveryFor(this.db.pool, id, type);
  }

  async enqueue(id: string, type: DocumentType, actor: User, expectedEmail?: string) {
    return this.db.transaction(async (tx) => {
      const row = await readSale(tx, id, actor, true);
      if (!row.paidAt) throw new DomainError(409, 'checkout_unpaid', 'La vente doit être réglée.');
      const recipient = row.loyaltyCustomer?.email;
      if (!recipient)
        throw new DomainError(409, 'loyalty_card_required', 'Aucune carte de fidélité associée.');
      if (expectedEmail && expectedEmail !== recipient) {
        throw new DomainError(
          409,
          'recipient_changed',
          'L’e-mail du client a changé. Vérifie la nouvelle adresse avant l’envoi.',
        );
      }

      if (type === 'invoice' && !(await readInvoice(tx, id))) {
        throw new DomainError(404, 'invoice_not_found', 'Facture inconnue.');
      }
      await tx.query(
        `INSERT INTO deliveries (sale_id,type,recipient_email) VALUES ($1,$2,$3)
         ON CONFLICT (sale_id,type) DO UPDATE SET status='pending', generation=deliveries.generation+1,
           attempts=0, dispatch_after=now(), last_error=null, worker_instance=null,
           recipient_email=excluded.recipient_email
         WHERE deliveries.status='failed'`,
        [id, type, recipient],
      );
      return deliveryFor(tx, id, type);
    });
  }

  /**
   * Encaissement coordonné par la caisse, sur la vente verrouillée : contrôle du stock, paiement
   * (rejouable pour une même vente), sortie de stock (rejouable aussi), puis vente marquée payée.
   *
   * Seul un refus confirmé du stock (409 insufficient_stock : rien n'a été sorti) annule le
   * paiement. Si le résultat de la sortie est inconnu (coupure, délai, erreur du service), le
   * paiement est gardé et l'erreur remonte : rejouer le même corps reprend à partir du mouvement
   * déjà enregistré, sans payer ni décrémenter deux fois.
   *
   * Le panier est figé dès le début de l'encaissement (checkout_started_at, validé avant tout
   * appel aux services) : tant que la vente n'est pas payée, ses lignes ne changent plus, et le
   * rejeu porte forcément sur les articles déjà payés ou sortis. Il n'est libéré que sur un refus
   * confirmé, quand rien n'a été sorti du stock et qu'aucun débit carte ne reste accepté.
   *
   * La demande de paiement (mode et montant présenté) est enregistrée en même temps : tant que la
   * vente n'est ni close ni libérée, un rejeu avec un autre mode ou montant est refusé. Sinon un
   * débit carte déjà accepté pourrait rester actif pendant que la vente est close en espèces.
   */
  async finalize(id: string, input: PaymentInput, actor: User): Promise<Sale> {
    await this.db.transaction(async (tx) => {
      const row = await readSale(tx, id, actor, true);
      if (row.paidAt) return;
      if (row.checkoutAttempt) {
        if (!sameRequest(row.checkoutAttempt, input)) throw conflict(row.checkoutAttempt);
        return;
      }
      await tx.query(
        `UPDATE sales SET checkout_started_at=coalesce(checkout_started_at, now()), checkout_attempt=$2
         WHERE id=$1`,
        [id, JSON.stringify({ method: input.method, tenderedCents: input.tenderedCents })],
      );
    });
    try {
      return await this.shown(await this.complete(id, input, actor));
    } catch (error) {
      if (error instanceof DomainError && settledWithoutEffect.has(error.code)) {
        // Stock insuffisant, au premier essai comme au rejeu : un débit carte a pu être accepté
        // (réponse perdue). Il est annulé avant de libérer le panier ; si l'annulation échoue,
        // l'erreur remonte et le panier reste figé jusqu'au prochain rejeu.
        if (input.method === 'card' && error.code === 'insufficient_stock')
          await this.payments.void(id);
        await this.db.pool.query(
          'UPDATE sales SET checkout_started_at=NULL, checkout_attempt=NULL WHERE id=$1 AND paid_at IS NULL',
          [id],
        );
      }
      throw error;
    }
  }

  async find(id: string, actor: User): Promise<Sale> {
    return this.db.transaction(async (tx) => {
      const row = await readSale(tx, id, actor, true);
      const sale = await saleDetails(tx, row);
      const invoice = row.paidAt ? await readInvoice(tx, id) : null;

      return { ...sale, invoiceIssued: invoice !== null };
    });
  }

  async issueInvoice(id: string, input: BillingDetails, actor: User) {
    return this.db.transaction(async (tx) => {
      const row = await readSale(tx, id, actor, true);
      if (!row.paidAt) throw new DomainError(409, 'checkout_unpaid', 'La vente doit être réglée.');
      const previous = await readInvoice(tx, id);
      if (previous) {
        if (previous.name !== input.name || previous.address !== input.address) {
          throw new DomainError(409, 'invoice_exists', 'Une facture a déjà été émise.');
        }
        return previous;
      }
      await tx.query('INSERT INTO invoices (sale_id,name,address) VALUES ($1,$2,$3)', [
        id,
        input.name,
        input.address,
      ]);
      const invoice = await readInvoice(tx, id);
      if (!invoice) throw new Error('Invoice was not issued.');
      return invoice;
    });
  }

  async linkCard(id: string, code: null | string, actor: User): Promise<Sale> {
    return this.shown(
      await this.db.transaction(async (tx) => {
        const row = await readSale(tx, id, actor, true);
        open(row);
        if (code && row.loyaltyId) {
          throw new DomainError(
            409,
            'loyalty_card_already_linked',
            'Une carte de fidélité est déjà associée à cette vente.',
          );
        }

        const card = code ? await findCard(tx, code) : undefined;
        if (code && !card)
          throw new DomainError(404, 'loyalty_card_not_found', 'Carte de fidélité inconnue.');

        await tx.query('UPDATE sales SET loyalty_id=$2 WHERE id=$1', [id, card?.id ?? null]);
        return saleDetails(tx, await readSale(tx, id, actor));
      }),
    );
  }

  async list(actor: User, after?: string) {
    return this.db.transaction(async (tx) => {
      await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      const cursor = after ? await readSale(tx, after, actor) : null;
      const { rows } = await tx.query<SaleRow>(
        `SELECT ${saleColumns} FROM sales s LEFT JOIN loyalty_cards c ON c.id=s.loyalty_id
         WHERE ($1::uuid IS NULL OR s.cashier_id=$1)
           AND ($2::timestamptz IS NULL OR (s.created_at,s.id)<($2,$3::uuid))
         ORDER BY s.created_at DESC, s.id DESC LIMIT 101`,
        [
          can(actor.role, 'sales:read_all') ? null : actor.id,
          cursor?.createdAt ?? null,
          cursor?.id ?? null,
        ],
      );
      const items = await saleSummaries(tx, rows.slice(0, 100));
      return { items, nextAfter: rows[100] ? (items[99]?.id ?? null) : null };
    });
  }

  async pdf(id: string, type: DocumentType, actor: User): Promise<Buffer> {
    const sale = await readSale(this.db.pool, id, actor);
    const receipt = await readReceipt(this.db.pool, sale, type);
    return renderReceipt(receipt);
  }

  async removeLine(id: string, gencod: string, actor: User): Promise<Sale> {
    return this.shown(
      await this.db.transaction(async (tx) => {
        const row = await readSale(tx, id, actor, true);
        open(row);
        await tx.query('DELETE FROM sale_lines WHERE sale_id=$1 AND gencod=$2', [id, gencod]);
        return saleDetails(tx, row);
      }),
    );
  }

  async setLine(saleId: string, gencod: string, quantity: number, actor: User): Promise<Sale> {
    return this.shown(
      await this.db.transaction(async (tx) => {
        const row = await readSale(tx, saleId, actor, true);
        open(row);
        const lines = await readSaleLines(tx, row.id);
        const existing = lines.find((line) => line.gencod === gencod);
        if (!existing && lines.length >= 100)
          throw new DomainError(400, 'too_many_lines', 'Maximum de 100 lignes.');
        const product = existing ?? (await this.articles.find(gencod));
        if (product.unitPriceCents === null || product.vatRateBps === null) {
          throw new DomainError(
            409,
            'article_pricing_required',
            'Renseigne le prix et la TVA de cet article avant de le vendre.',
          );
        }
        const { totals } = calculate([
          ...lines.filter((line) => line.gencod !== gencod),
          {
            ...product,
            quantity,
            unitPriceCents: product.unitPriceCents,
            vatRateBps: product.vatRateBps,
          },
        ]);
        if (totals.totalCents > 1_000_000_000)
          throw new DomainError(400, 'checkout_amount', 'Montant du panier trop élevé.');
        await tx.query(
          `INSERT INTO sale_lines (sale_id,gencod,name,brand,category,unit_price_cents,vat_rate_bps,quantity,sold_by_weight)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (sale_id,gencod) DO UPDATE SET quantity=excluded.quantity`,
          [
            saleId,
            gencod,
            product.name,
            product.brand,
            product.category,
            product.unitPriceCents,
            product.vatRateBps,
            quantity,
            product.soldByWeight ?? false,
          ],
        );
        return saleDetails(tx, row);
      }),
    );
  }

  /** Encaissement proprement dit, sur la vente verrouillée et son panier figé. */
  private async complete(id: string, input: PaymentInput, actor: User): Promise<Sale> {
    return this.db.transaction(async (tx) => {
      const sale = await saleDetails(tx, await readSale(tx, id, actor, true));
      if (sale.payment) {
        if (!sameRequest(sale.payment, input)) throw conflict();
        return sale;
      }
      if (sale.lines.length === 0)
        throw new DomainError(409, 'empty_checkout', 'Le panier est vide.');

      const lines = sale.lines.map(({ gencod, quantity }) => ({ gencod, quantity }));
      await this.stock.available(id, lines);
      const payment = await this.settle(id, sale.totals.totalCents, input);
      await this.stock.exit(id, lines);

      const seller = await this.store.snapshot(tx);
      await tx.query('UPDATE sales SET paid_at=$2, seller=$3, payment=$4 WHERE id=$1', [
        id,
        payment.processedAt,
        seller,
        payment,
      ]);
      return {
        ...sale,
        paidAt: payment.processedAt,
        payment,
        pendingPayment: null,
        status: 'paid' as const,
      };
    });
  }

  /**
   * Règlement de la vente. Les espèces sont réglées en caisse (monnaie rendue, sans référence) ;
   * la carte passe par le service payment, qui attribue la référence et peut être annulé.
   */
  private async settle(saleId: string, amountCents: number, input: PaymentInput) {
    if (input.method === 'cash') {
      if (input.tenderedCents < amountCents) throw declined();
      const payment: Payment = {
        amountCents,
        changeCents: input.tenderedCents - amountCents,
        method: 'cash',
        processedAt: new Date().toISOString(),
        reference: null,
        tenderedCents: input.tenderedCents,
      };
      return payment;
    }

    const {
      accepted,
      id: _id,
      ...payment
    } = await this.payments.pay(saleId, amountCents, input.tenderedCents);
    if (!accepted) throw declined();
    return payment;
  }

  /** Vente modifiée : l'afficheur client de la caisse se met à jour. */
  private async shown(sale: Sale): Promise<Sale> {
    await this.displays.changed(sale.cashierId);
    return sale;
  }
}
