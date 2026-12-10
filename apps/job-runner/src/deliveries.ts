import { Injectable, Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';

import type { DocumentType } from '@checkoff/contracts';
import { DomainError } from '@checkoff/contracts';
import type { RenderJob } from '@checkoff/infra';
import {
  Database,
  deliveryFor,
  fromEnvInt,
  instanceId,
  publishEvent,
  queueName,
  queueOptions,
  queuePrefix,
  readReceipt,
  readSale,
  sendReceiptEmail,
} from '@checkoff/infra';

import type { Connection, JobHandler, WorkerMode } from './handler.js';

interface Outcome {
  /** Message de l'échec à faire rejouer par BullMQ, null sinon. */
  error: null | string;
  /** Envoi dont l'état a changé, à annoncer en temps réel. */
  task: DeliveryTask | null;
}
interface ReadyJob {
  generation: number;
  id: string;
}
interface DeliveryTask {
  generation: number;
  recipientEmail: null | string;
  saleId: string;
  status: 'failed' | 'pending' | 'sent';
  type: DocumentType;
}

/**
 * File receipt-email : les demandes d'envoi inscrites dans `deliveries` (outbox) sont publiées
 * dans BullMQ, puis un worker fait rendre et envoyer chaque justificatif par le service receipt.
 */
@Injectable()
export class ReceiptDeliveries implements JobHandler {
  private dispatch?: Promise<void>;
  private events?: Redis;
  private readonly log = new Logger(ReceiptDeliveries.name);
  private queue?: Queue<RenderJob>;
  private timer?: ReturnType<typeof setInterval>;
  private worker?: Worker<RenderJob>;

  constructor(private readonly db: Database) {}

  start(connection: Connection, mode: WorkerMode): void {
    if (mode !== 'email') {
      this.queue = new Queue<RenderJob>(queueName, {
        connection: { ...connection, commandTimeout: 3000, maxRetriesPerRequest: 1 },
        defaultJobOptions: queueOptions,
        prefix: queuePrefix,
      });
      this.queue.on('error', () => {
        this.log.warn('Redis indisponible pour la publication.');
      });
      this.timer = setInterval(
        () => {
          this.tick();
        },
        fromEnvInt('DISPATCH_INTERVAL_MS', 500),
      );
      this.tick();
    }
    if (mode !== 'dispatch') {
      // Client dédié aux annonces temps réel : un échec de publication ne bloque jamais l'envoi.
      this.events = new Redis({ ...connection, commandTimeout: 1000, maxRetriesPerRequest: 1 });
      this.events.on('error', () => {
        this.log.warn('Redis indisponible pour les annonces temps réel.');
      });
      this.worker = new Worker<RenderJob>(queueName, (job) => this.send(job), {
        concurrency: fromEnvInt('WORKER_CONCURRENCY', 2),
        connection,
        prefix: queuePrefix,
      });
      this.worker.on('error', () => {
        this.log.warn('Redis ou la file BullMQ est indisponible.');
      });
    }
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.dispatch;
    await this.worker?.close();
    await this.queue?.close();
    this.events?.disconnect();
  }

  /** Annonce le nouvel état d'un envoi à la caisse qui a fait la vente (et aux administrateurs). */
  private async announce(task: DeliveryTask): Promise<void> {
    if (!this.events) return;
    const {
      rows: [sale],
    } = await this.db.pool.query<{ cashierId: string }>(
      'SELECT cashier_id AS "cashierId" FROM sales WHERE id=$1',
      [task.saleId],
    );
    if (!sale) return;
    await publishEvent(this.events, {
      cashierId: sale.cashierId,
      event: {
        delivery: await deliveryFor(this.db.pool, task.saleId, task.type),
        documentType: task.type,
        saleId: task.saleId,
        type: 'delivery',
      },
    });
  }

  private async publish(queue: Queue<RenderJob>): Promise<void> {
    await this.db.transaction(async (tx) => {
      const { rows } = await tx.query<ReadyJob>(
        `SELECT id, generation FROM deliveries WHERE status='pending' AND dispatch_after <= now()
         ORDER BY dispatch_after,id LIMIT 20 FOR UPDATE SKIP LOCKED`,
      );
      for (const { generation, id } of rows) {
        const job = await queue.add(
          'render-and-send',
          { deliveryId: id, generation },
          { jobId: `${id}-${generation}` },
        );
        if ((await job.getState()) === 'failed') {
          await tx.query(
            `UPDATE deliveries SET status='failed',
             last_error=coalesce(last_error,'Le traitement BullMQ a été interrompu.')
             WHERE id=$1`,
            [id],
          );
          continue;
        }
        await tx.query(
          "UPDATE deliveries SET dispatch_after=now()+interval '60 seconds' WHERE id=$1",
          [id],
        );
      }
    });
  }

  /** Traitement d'un envoi : le service receipt rend le PDF et l'envoie par SMTP. */
  private async send(job: Job<RenderJob>): Promise<void> {
    const { deliveryId, generation } = job.data;
    const attempt = job.attemptsMade + 1;
    const outcome = await this.db.transaction(async (tx): Promise<Outcome> => {
      const {
        rows: [task],
      } = await tx.query<DeliveryTask>(
        `SELECT generation,recipient_email AS "recipientEmail",status,sale_id AS "saleId",type
         FROM deliveries WHERE id=$1 FOR UPDATE`,
        [deliveryId],
      );
      if (task?.generation !== generation || task.status !== 'pending')
        return { error: null, task: null };
      const lastAttempt = attempt >= (job.opts.attempts ?? 1);
      try {
        const sale = await readSale(tx, task.saleId);
        const {
          rows: [card],
        } = await tx.query<{ email: string }>(
          'SELECT email FROM loyalty_cards WHERE id=$1 FOR SHARE',
          [sale.loyaltyId],
        );
        if (!card)
          throw new DomainError(409, 'recipient_missing', 'La carte de fidélité a été retirée.');
        await sendReceiptEmail(
          await readReceipt(tx, sale, task.type),
          task.recipientEmail ?? card.email,
          `<${deliveryId}-${generation}@checkoff.local>`,
        );
      } catch (error) {
        const missing = error instanceof DomainError && error.code === 'recipient_missing';
        const message =
          error instanceof DomainError
            ? error.message
            : 'Le serveur de messagerie a refusé ou interrompu l’envoi.';
        await tx.query(
          'UPDATE deliveries SET status=$2, attempts=$3, last_error=$4, worker_instance=$5 WHERE id=$1',
          [
            deliveryId,
            lastAttempt || missing ? 'failed' : 'pending',
            attempt,
            message,
            instanceId(),
          ],
        );
        return { error: missing ? null : message, task };
      }
      await tx.query(
        "UPDATE deliveries SET status='sent', attempts=$2, sent_at=now(), last_error=null, worker_instance=$3 WHERE id=$1",
        [deliveryId, attempt, instanceId()],
      );
      return { error: null, task };
    });
    // Après la validation, pour que la caisse lise l'état enregistré.
    if (outcome.task)
      await this.announce(outcome.task).catch(() => {
        this.log.warn('Annonce temps réel de l’envoi impossible.');
      });
    if (outcome.error) throw new Error(outcome.error);
  }

  private tick(): void {
    if (this.dispatch || !this.queue) return;
    this.dispatch = this.publish(this.queue)
      .catch(() => {
        this.log.warn('Publication différée des envois.');
      })
      .finally(() => {
        this.dispatch = undefined;
      });
  }
}
