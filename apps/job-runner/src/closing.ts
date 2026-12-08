import { Injectable, Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { Queue, Worker } from 'bullmq';

import type { ClosingReport, RegisterReport, SaleSummary } from '@checkoff/contracts';
import type { ClosingJob, ClosingReportRow, SaleRow } from '@checkoff/infra';
import {
  businessDateOf,
  closingQueueName,
  closingQueueOptions,
  closingReportColumns,
  Database,
  instanceId,
  presentClosingReport,
  queuePrefix,
  required,
  saleColumns,
  saleSummaries,
  sendClosingReportEmail,
  sendRegisterReportEmail,
  storeTimeZone,
} from '@checkoff/infra';

import type { Connection, JobHandler, WorkerMode } from './handler.js';

type Totals = Omit<ClosingReport, 'businessDate' | 'generatedAt' | 'sentAt'>;

interface RegisterClosingRow {
  cashier: string;
  cashierId: string;
  closedAt: Date;
  id: string;
  openedAt: Date;
}

/** Cumuls d'une journée à partir des ventes payées : totaux, TVA par taux, montant par mode. */
export function summarize(sales: SaleSummary[]): Totals {
  const vat = new Map<number, number>();
  const totals: Totals = {
    byMethod: { card: 0, cash: 0 },
    itemCount: 0,
    netCents: 0,
    salesCount: sales.length,
    totalCents: 0,
    vatBreakdown: [],
    vatCents: 0,
  };
  for (const sale of sales) {
    totals.itemCount += sale.totals.itemCount;
    totals.netCents += sale.totals.netCents;
    totals.vatCents += sale.totals.vatCents;
    totals.totalCents += sale.totals.totalCents;
    if (sale.payment) totals.byMethod[sale.payment.method] += sale.totals.totalCents;
    for (const { amountCents, rateBps } of sale.totals.vatBreakdown)
      vat.set(rateBps, (vat.get(rateBps) ?? 0) + amountCents);
  }
  totals.vatBreakdown = [...vat]
    .toSorted(([left], [right]) => left - right)
    .map(([rateBps, amountCents]) => ({ amountCents, rateBps }));
  return totals;
}

/**
 * File closing-report : chaque soir, le planificateur BullMQ (CLOSING_REPORT_CRON, fuseau du
 * magasin) dépose une tâche ; un administrateur peut aussi demander une journée depuis l'API. Le
 * planificateur est enregistré sous un identifiant fixe : plusieurs réplicas ne le dupliquent pas.
 */
@Injectable()
export class ClosingReports implements JobHandler {
  private readonly log = new Logger(ClosingReports.name);
  private queue?: Queue<ClosingJob>;
  private recipient = '';
  private worker?: Worker<ClosingJob>;

  constructor(private readonly db: Database) {}

  /** Calcule et enregistre le rapport d'une journée ; un nouveau calcul remplace l'ancien. */
  async generate(businessDate: string): Promise<ClosingReport> {
    return this.db.transaction(async (tx) => {
      const { rows } = await tx.query<SaleRow>(
        `SELECT ${saleColumns} FROM sales s LEFT JOIN loyalty_cards c ON c.id=s.loyalty_id
         WHERE s.paid_at >= ($1::date::timestamp AT TIME ZONE $2)
           AND s.paid_at < (($1::date + 1)::timestamp AT TIME ZONE $2)
         ORDER BY s.paid_at`,
        [businessDate, storeTimeZone()],
      );
      const totals = summarize(await saleSummaries(tx, rows));
      const {
        rows: [row],
      } = await tx.query<ClosingReportRow>(
        `INSERT INTO closing_reports (business_date, sales_count, item_count, net_cents, vat_cents,
           total_cents, vat_breakdown, by_method, worker_instance)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (business_date) DO UPDATE SET sales_count=excluded.sales_count,
           item_count=excluded.item_count, net_cents=excluded.net_cents,
           vat_cents=excluded.vat_cents, total_cents=excluded.total_cents,
           vat_breakdown=excluded.vat_breakdown, by_method=excluded.by_method,
           generated_at=now(), sent_at=NULL, worker_instance=excluded.worker_instance
         RETURNING ${closingReportColumns}`,
        [
          businessDate,
          totals.salesCount,
          totals.itemCount,
          totals.netCents,
          totals.vatCents,
          totals.totalCents,
          JSON.stringify(totals.vatBreakdown),
          JSON.stringify(totals.byMethod),
          instanceId(),
        ],
      );
      if (!row) throw new Error('Closing report was not saved.');
      return presentClosingReport(row);
    });
  }

  /**
   * Calcule le rapport d'une caisse clôturée : ventes payées par son caissier pendant la période.
   * L'API dépose la tâche dans la transaction de la clôture : tant que celle-ci n'est pas validée,
   * la ligne est introuvable et la tâche échoue, puis BullMQ la relance.
   */
  async generateRegister(id: string): Promise<RegisterReport> {
    return this.db.transaction(async (tx) => {
      const {
        rows: [closing],
      } = await tx.query<RegisterClosingRow>(
        `SELECT id, cashier_id AS "cashierId", cashier_username AS cashier,
           opened_at AS "openedAt", closed_at AS "closedAt"
         FROM register_closings WHERE id=$1 FOR UPDATE`,
        [id],
      );
      if (!closing) throw new Error(`Register closing ${id} is not committed yet.`);
      const { rows } = await tx.query<SaleRow>(
        `SELECT ${saleColumns} FROM sales s LEFT JOIN loyalty_cards c ON c.id=s.loyalty_id
         WHERE s.cashier_id=$1 AND s.paid_at >= $2 AND s.paid_at < $3 ORDER BY s.paid_at`,
        [closing.cashierId, closing.openedAt, closing.closedAt],
      );
      const totals = summarize(await saleSummaries(tx, rows));
      const {
        rows: [saved],
      } = await tx.query<{ generatedAt: Date; sentAt: Date | null }>(
        `UPDATE register_closings SET sales_count=$2, item_count=$3, net_cents=$4, vat_cents=$5,
           total_cents=$6, vat_breakdown=$7, by_method=$8, generated_at=now(), worker_instance=$9
         WHERE id=$1 RETURNING generated_at AS "generatedAt", sent_at AS "sentAt"`,
        [
          id,
          totals.salesCount,
          totals.itemCount,
          totals.netCents,
          totals.vatCents,
          totals.totalCents,
          JSON.stringify(totals.vatBreakdown),
          JSON.stringify(totals.byMethod),
          instanceId(),
        ],
      );
      if (!saved) throw new Error('Register report was not saved.');
      return {
        ...totals,
        cashier: closing.cashier,
        closedAt: closing.closedAt.toISOString(),
        generatedAt: saved.generatedAt.toISOString(),
        id,
        openedAt: closing.openedAt.toISOString(),
        sentAt: saved.sentAt?.toISOString() ?? null,
      };
    });
  }

  async start(connection: Connection, mode: WorkerMode): Promise<void> {
    if (mode !== 'email') {
      this.queue = new Queue<ClosingJob>(closingQueueName, {
        connection: { ...connection, commandTimeout: 3000, maxRetriesPerRequest: 1 },
        defaultJobOptions: closingQueueOptions,
        prefix: queuePrefix,
      });
      this.queue.on('error', () => {
        this.log.warn('Redis indisponible pour la planification des clôtures.');
      });
      await this.queue
        .upsertJobScheduler(
          'daily-closing',
          { pattern: process.env.CLOSING_REPORT_CRON || '0 22 * * *', tz: storeTimeZone() },
          { data: {}, name: 'closing-report', opts: closingQueueOptions },
        )
        .catch(() => {
          this.log.warn('Planification des clôtures différée : Redis est indisponible.');
        });
    }
    if (mode !== 'dispatch') {
      this.recipient = required('CLOSING_REPORT_TO');
      this.worker = new Worker<ClosingJob>(closingQueueName, (job) => this.process(job), {
        connection,
        prefix: queuePrefix,
      });
      this.worker.on('error', () => {
        this.log.warn('Redis ou la file des clôtures est indisponible.');
      });
    }
  }

  async stop(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
  }

  /** Une tâche planifiée porte sur la journée de son déclenchement prévu, pas de sa création. */
  private async process(job: Job<ClosingJob>): Promise<void> {
    if (job.data.registerClosingId) {
      await this.processRegister(job.data.registerClosingId);
      return;
    }
    const scheduledAt = job.timestamp + (job.opts.delay ?? 0);
    const businessDate = job.data.businessDate ?? businessDateOf(scheduledAt);
    const report = await this.generate(businessDate);
    await sendClosingReportEmail({
      // Même Message-ID pour toutes les tentatives d'une même tâche.
      messageId: `<closing-${businessDate}-${scheduledAt}@checkoff.local>`,
      report,
      storeName: await this.storeName(),
      to: this.recipient,
    });
    await this.db.pool.query(
      'UPDATE closing_reports SET sent_at=now(), worker_instance=$2 WHERE business_date=$1',
      [businessDate, instanceId()],
    );
  }

  private async processRegister(id: string): Promise<void> {
    const report = await this.generateRegister(id);
    await sendRegisterReportEmail({
      messageId: `<register-${id}@checkoff.local>`,
      report,
      storeName: await this.storeName(),
      to: this.recipient,
    });
    await this.db.pool.query(
      'UPDATE register_closings SET sent_at=now(), worker_instance=$2 WHERE id=$1',
      [id, instanceId()],
    );
  }

  private async storeName(): Promise<string> {
    const {
      rows: [store],
    } = await this.db.pool.query<{ name: string }>(
      'SELECT name FROM store_settings WHERE singleton',
    );
    return store?.name ?? 'Checkoff';
  }
}
