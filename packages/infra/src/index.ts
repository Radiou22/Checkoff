import type { JobsOptions } from 'bullmq';
import type { PoolClient } from 'pg';
import { Pool } from 'pg';

import type {
  ClosingReport,
  ClosingReportEmail,
  Delivery,
  DocumentType,
  EscposTicket,
  Invoice,
  LoyaltyCardDocument,
  PaymentInput,
  PricedArticle,
  PublishedEvent,
  Receipt,
  RegisterReportEmail,
  Sale,
  User,
} from '@checkoff/contracts';
import { calculate, can, DomainError } from '@checkoff/contracts';

export type Queryable = Pick<PoolClient, 'query'>;

export interface SaleRow {
  cashierId: string;
  /** Demande de paiement de l'encaissement en cours : un rejeu doit la reprendre à l'identique. */
  checkoutAttempt: null | PaymentInput;
  /** Début de l'encaissement : le panier est figé jusqu'au paiement ou à l'abandon sans effet. */
  checkoutStartedAt: Date | null;
  createdAt: Date;
  id: string;
  loyaltyCode: null | string;
  loyaltyCustomer: NonNullable<Sale['loyaltyCustomer']> | null;
  loyaltyId: null | string;
  paidAt: Date | null;
  /** Copie du paiement accepté, faite par la caisse au moment de l'encaissement. */
  payment: null | Sale['payment'];
  seller: null | SellerSnapshot;
}

export type SellerSnapshot = Omit<Receipt['seller'], 'logo'> & { logoId?: null | string };

export interface RenderJob {
  deliveryId: string;
  generation: number;
}

export const queueName = 'receipt-email';

/**
 * Rapport de clôture. Journée du magasin : sans date, le job planifié porte sur la journée de son
 * déclenchement. Clôture d'une caisse : registerClosingId désigne la ligne de register_closings.
 */
export interface ClosingJob {
  businessDate?: string;
  registerClosingId?: string;
}

export const closingQueueName = 'closing-report';

/** Files connues du job runner, sélectionnées par instance avec JOB_QUEUES. */
export const jobQueues = [queueName, closingQueueName] as const;

export const closingQueueOptions: JobsOptions = {
  attempts: 3,
  backoff: { delay: 5000, type: 'exponential' },
  removeOnComplete: true,
  removeOnFail: { age: 604_800 },
};

/** Canal Redis pub/sub des évènements temps réel, relayés par chaque réplica de l'API. */
export const eventsChannel = 'checkoff:events';

/** Canal Redis des sessions révoquées : chaque réplica de l'API ferme leurs flux d'évènements. */
export const revokedSessionsChannel = 'checkoff:sessions:revoked';

/** Client Redis capable de publier (ioredis), sans imposer la dépendance aux paquets. */
export interface Publisher {
  publish(channel: string, message: string): Promise<number>;
}

/**
 * Publie un évènement après la validation de la transaction qui l'a produit. Le temps réel est un
 * confort : une panne de Redis ne fait pas échouer l'opération, le front garde ses relectures.
 */
export async function publishEvent(redis: Publisher, message: PublishedEvent): Promise<void> {
  await redis.publish(eventsChannel, JSON.stringify(message)).catch(() => 0);
}

export function storeTimeZone(): string {
  return process.env.STORE_TIME_ZONE || 'Europe/Paris';
}

/** Journée du magasin (AAAA-MM-JJ) à un instant donné, dans le fuseau du magasin. */
export function businessDateOf(at: number, timeZone = storeTimeZone()): string {
  return new Intl.DateTimeFormat('en-CA', {
    day: '2-digit',
    month: '2-digit',
    timeZone,
    year: 'numeric',
  }).format(at);
}

/** Connexion BullMQ à partir de REDIS_URL : partagée par le job runner et l'API. */
export function redisConnection(value = required('REDIS_URL')) {
  const redis = new URL(value);
  if (!['redis:', 'rediss:'].includes(redis.protocol)) throw new Error('REDIS_URL invalide.');
  return {
    db: Number(redis.pathname.slice(1) || 0),
    host: redis.hostname,
    password: redis.password ? decodeURIComponent(redis.password) : undefined,
    port: Number(redis.port || 6379),
    tls: redis.protocol === 'rediss:' ? {} : undefined,
    username: redis.username ? decodeURIComponent(redis.username) : undefined,
  };
}

export const queuePrefix = 'checkoff:queue';

export const queueOptions: JobsOptions = {
  attempts: 4,
  backoff: { delay: 2000, type: 'exponential' },
  removeOnComplete: { age: 86_400 },
  removeOnFail: { age: 604_800 },
};

export const productColumns =
  'gencod, name, brand, category, unit_price_cents AS "unitPriceCents", vat_rate_bps AS "vatRateBps", sold_by_weight AS "soldByWeight"';

export const saleColumns = `s.id, s.cashier_id AS "cashierId", s.created_at AS "createdAt", s.paid_at AS "paidAt",
  s.loyalty_id AS "loyaltyId", c.code AS "loyaltyCode", s.payment, s.seller,
  CASE WHEN c.id IS NOT NULL THEN jsonb_build_object(
    'email', c.email, 'firstName', c.first_name, 'lastName', c.last_name,
    'billingAddress', c.billing_address
  ) END AS "loyaltyCustomer",
  s.checkout_started_at AS "checkoutStartedAt", s.checkout_attempt AS "checkoutAttempt"`;

export const userColumns = 'id, username, role, active, built_in AS "builtIn"';

export function required(key: string, minimumLength = 1): string {
  const value = process.env[key];
  if (!value || value.length < minimumLength)
    throw new Error(`${key} est requis (${minimumLength} caractères minimum).`);
  return value;
}

export function fromEnvInt(key: string, fallback: number): number {
  const value = Number(process.env[key] || fallback);
  if (!Number.isSafeInteger(value) || value < 1)
    throw new Error(`${key} doit être un entier positif.`);
  return value;
}

export function instanceId(): string {
  return process.env.INSTANCE_ID || process.env.HOSTNAME || 'local';
}

export class Database {
  readonly pool = new Pool({
    connectionString: required('DATABASE_URL'),
    connectionTimeoutMillis: 4000,
    max: fromEnvInt('DB_POOL_SIZE', 8),
    statement_timeout: 10_000,
  });

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }

  async transaction<T>(run: (client: Queryable) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const value = await run(client);
      await client.query('COMMIT');
      return value;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}

export async function readSale(
  db: Queryable,
  id: string,
  actor?: User,
  lock = false,
): Promise<SaleRow> {
  // Sans la permission de voir toutes les ventes, un compte ne lit que les siennes.
  const own = actor !== undefined && !can(actor.role, 'sales:read_all');
  const scope = own ? ' AND s.cashier_id = $2' : '';
  const values = own ? [id, actor.id] : [id];
  const {
    rows: [row],
  } = await db.query<SaleRow>(
    `SELECT ${saleColumns} FROM sales s LEFT JOIN loyalty_cards c ON c.id = s.loyalty_id
     WHERE s.id = $1 ${scope} ${lock ? 'FOR NO KEY UPDATE OF s' : ''}`,
    values,
  );
  if (!row) throw new DomainError(404, 'checkout_not_found', 'Caisse inconnue.');
  return row;
}

export async function readSaleLines(
  db: Queryable,
  saleId: string,
): Promise<(PricedArticle & { quantity: number })[]> {
  const { rows } = await db.query<PricedArticle & { quantity: number }>(
    `SELECT ${productColumns}, quantity FROM sale_lines WHERE sale_id = $1 ORDER BY gencod`,
    [saleId],
  );
  return rows;
}

function presentSale(row: SaleRow, products: (PricedArticle & { quantity: number })[]): Sale {
  return {
    ...calculate(products),
    cashierId: row.cashierId,
    createdAt: row.createdAt.toISOString(),
    id: row.id,
    loyaltyCode: row.loyaltyCode,
    paidAt: row.paidAt?.toISOString() ?? null,
    payment: row.paidAt ? (row.payment ?? null) : null,
    pendingPayment: row.paidAt ? null : row.checkoutAttempt,
    status: row.paidAt ? 'paid' : 'open',
  };
}

export async function saleDetails(db: Queryable, row: SaleRow): Promise<Sale> {
  return {
    ...presentSale(row, await readSaleLines(db, row.id)),
    loyaltyCustomer: row.loyaltyCustomer,
  };
}

export async function saleSummaries(db: Queryable, rows: SaleRow[]) {
  if (rows.length === 0) return [];
  const products = await db.query<PricedArticle & { quantity: number; saleId: string }>(
    `SELECT sale_id AS "saleId", ${productColumns}, quantity
     FROM sale_lines WHERE sale_id=ANY($1::uuid[]) ORDER BY gencod`,
    [rows.map(({ id }) => id)],
  );
  const bySale = new Map<string, (PricedArticle & { quantity: number })[]>();
  for (const { saleId, ...line } of products.rows) {
    const lines = bySale.get(saleId);
    if (lines) lines.push(line);
    else bySale.set(saleId, [line]);
  }
  return rows.map((row) => {
    const { lines: _lines, ...summary } = presentSale(row, bySale.get(row.id) ?? []);
    return summary;
  });
}

export async function readInvoice(db: Queryable, saleId: string): Promise<Invoice | null> {
  const {
    rows: [row],
  } = await db.query<Omit<Invoice, 'issuedAt'> & { issuedAt: Date }>(
    'SELECT sale_id AS "saleId", number, name, address, issued_at AS "issuedAt" FROM invoices WHERE sale_id = $1',
    [saleId],
  );
  return row ? { ...row, issuedAt: row.issuedAt.toISOString() } : null;
}

export async function readReceipt(
  db: Queryable,
  row: SaleRow,
  type: DocumentType,
): Promise<Receipt> {
  if (!row.paidAt || !row.seller)
    throw new DomainError(409, 'checkout_unpaid', 'La vente doit être réglée.');
  const invoice = type === 'invoice' ? await readInvoice(db, row.id) : null;
  if (type === 'invoice' && !invoice)
    throw new DomainError(404, 'invoice_not_found', 'Facture inconnue.');

  const { logoId, ...seller } = row.seller;
  const sale = await saleDetails(db, row);
  if (logoId) {
    const {
      rows: [logo],
    } = await db.query<{ png: Buffer }>('SELECT png FROM store_logos WHERE id=$1', [logoId]);
    if (logo)
      return { invoice, sale, seller: { ...seller, logo: logo.png.toString('base64') }, type };
  }

  return { invoice, sale, seller, type };
}

export async function renderReceipt(payload: Receipt): Promise<Buffer> {
  return renderPdf('/internal/receipt', payload);
}

/** Ticket au format ESC/POS, rendu par le service receipt pour l'imprimante d'un poste. */
export async function renderTicketEscPos(payload: EscposTicket): Promise<Buffer> {
  return renderPdf('/internal/receipt/escpos', payload, 'application/octet-stream');
}

export async function renderLoyaltyCard(payload: LoyaltyCardDocument): Promise<Buffer> {
  return renderPdf('/internal/loyalty-card', payload);
}

async function renderPdf(
  path: string,
  payload: EscposTicket | LoyaltyCardDocument | Receipt,
  type = 'application/pdf',
): Promise<Buffer> {
  try {
    const response = await fetch(new URL(path, required('RECEIPT_URL')), {
      body: JSON.stringify(payload),
      headers: {
        'content-type': 'application/json',
        'x-checkoff-internal': required('INTERNAL_TOKEN', 32),
      },
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    if (response.ok && response.headers.get('content-type')?.startsWith(type)) {
      return Buffer.from(await response.arrayBuffer());
    }
  } catch {
    // Expose the same service error for timeouts and dropped connections.
  }
  throw new DomainError(
    503,
    'receipt_unavailable',
    'Le service de justificatifs est momentanément indisponible.',
  );
}

/**
 * Envoi d'un document par le service receipt, qui le rend et le transmet en SMTP. Un refus du
 * serveur de messagerie (502) se distingue d'un service receipt injoignable (503).
 */
async function sendByReceipt(path: string, body: unknown): Promise<void> {
  const response = await fetch(new URL(path, required('RECEIPT_URL')), {
    body: JSON.stringify(body),
    headers: {
      'content-type': 'application/json',
      'x-checkoff-internal': required('INTERNAL_TOKEN', 32),
    },
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  if (response?.ok) return;
  if (response?.status === 502)
    throw new DomainError(
      502,
      'mail_rejected',
      'Le serveur de messagerie a refusé ou interrompu l’envoi.',
    );
  throw new DomainError(
    503,
    'receipt_unavailable',
    'Le service de justificatifs est momentanément indisponible.',
  );
}

export async function sendReceiptEmail(
  payload: Receipt,
  to: string,
  messageId: string,
): Promise<void> {
  await sendByReceipt('/internal/receipt/email', { messageId, receipt: payload, to });
}

export async function sendClosingReportEmail(payload: ClosingReportEmail): Promise<void> {
  await sendByReceipt('/internal/reports/closing/email', payload);
}

export async function sendRegisterReportEmail(payload: RegisterReportEmail): Promise<void> {
  await sendByReceipt('/internal/reports/register/email', payload);
}

type DeliveryRow = Omit<Delivery, 'sentAt'> & { sentAt: Date | null };

export const deliveryColumns =
  'id, status, attempts, sent_at AS "sentAt", last_error AS "lastError", worker_instance AS "workerInstance"';

export function publicDelivery(row: DeliveryRow): Delivery {
  return { ...row, sentAt: row.sentAt?.toISOString() ?? null };
}

export async function deliveryFor(
  db: Queryable,
  saleId: string,
  type: DocumentType,
): Promise<Delivery> {
  const {
    rows: [row],
  } = await db.query<DeliveryRow>(
    `SELECT ${deliveryColumns} FROM deliveries WHERE sale_id = $1 AND type = $2`,
    [saleId, type],
  );
  if (!row) throw new DomainError(404, 'delivery_not_found', 'Aucun envoi demandé.');
  return publicDelivery(row);
}

export const closingReportColumns = `to_char(business_date, 'YYYY-MM-DD') AS "businessDate",
  sales_count AS "salesCount", item_count AS "itemCount", net_cents AS "netCents",
  vat_cents AS "vatCents", total_cents AS "totalCents", vat_breakdown AS "vatBreakdown",
  by_method AS "byMethod", generated_at AS "generatedAt", sent_at AS "sentAt"`;

export interface ClosingReportRow extends Omit<ClosingReport, 'generatedAt' | 'sentAt'> {
  generatedAt: Date;
  sentAt: Date | null;
}

export function presentClosingReport({
  generatedAt,
  sentAt,
  ...report
}: ClosingReportRow): ClosingReport {
  return {
    ...report,
    generatedAt: generatedAt.toISOString(),
    sentAt: sentAt?.toISOString() ?? null,
  };
}

/** Rapports de clôture, du plus récent au plus ancien, par pages de 31 journées. */
export async function readClosingReports(db: Queryable, before?: string) {
  const { rows } = await db.query<ClosingReportRow>(
    `SELECT ${closingReportColumns} FROM closing_reports
     WHERE ($1::date IS NULL OR business_date < $1) ORDER BY business_date DESC LIMIT 32`,
    [before ?? null],
  );
  const items = rows.slice(0, 31).map((row) => presentClosingReport(row));
  return { items, nextAfter: rows[31] ? (items[30]?.businessDate ?? null) : null };
}
