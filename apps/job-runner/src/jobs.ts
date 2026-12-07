import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Injectable, Logger, Module } from '@nestjs/common';
import type { Job } from 'bullmq';
import { Queue, Worker } from 'bullmq';
import nodemailer from 'nodemailer';

import type { DocumentType } from '@checkoff/contracts';
import { DomainError } from '@checkoff/contracts';
import type { RenderJob } from '@checkoff/infra';
import {
  Database,
  fromEnvInt,
  instanceId,
  queueName,
  queueOptions,
  queuePrefix,
  readReceipt,
  readSale,
  renderReceipt,
  required,
} from '@checkoff/infra';

interface ReadyJob {
  generation: number;
  id: string;
}
interface DeliveryTask {
  generation: number;
  saleId: string;
  status: 'failed' | 'pending' | 'sent';
  type: DocumentType;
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

@Injectable()
export class JobRunner implements OnApplicationBootstrap, OnModuleDestroy {
  private dispatch?: Promise<void>;
  private readonly log = new Logger(JobRunner.name);
  private mailer?: ReturnType<typeof smtpTransport>;
  private readonly mode = process.env.WORKER_MODE || 'both';
  private queue?: Queue<RenderJob>;
  private timer?: ReturnType<typeof setInterval>;
  private worker?: Worker<RenderJob>;

  constructor(private readonly db: Database) {}

  onApplicationBootstrap(): void {
    if (!['both', 'dispatch', 'email'].includes(this.mode))
      throw new Error('WORKER_MODE invalide.');
    const redis = new URL(required('REDIS_URL'));
    if (!['redis:', 'rediss:'].includes(redis.protocol)) throw new Error('REDIS_URL invalide.');
    const connection = {
      db: Number(redis.pathname.slice(1) || 0),
      host: redis.hostname,
      password: redis.password ? decodeURIComponent(redis.password) : undefined,
      port: Number(redis.port || 6379),
      tls: redis.protocol === 'rediss:' ? {} : undefined,
      username: redis.username ? decodeURIComponent(redis.username) : undefined,
    };
    if (this.mode !== 'email') {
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
    if (this.mode !== 'dispatch') {
      const from = required('MAIL_FROM');
      this.mailer = smtpTransport();
      this.worker = new Worker<RenderJob>(queueName, (job) => this.send(job, from), {
        concurrency: fromEnvInt('WORKER_CONCURRENCY', 2),
        connection,
        prefix: queuePrefix,
      });
      this.worker.on('error', () => {
        this.log.warn('Redis ou la file BullMQ est indisponible.');
      });
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.dispatch;
    await this.worker?.close();
    await this.queue?.close();
    this.mailer?.close();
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

  private async send(job: Job<RenderJob>, from: string): Promise<void> {
    const { deliveryId, generation } = job.data;
    const attempt = job.attemptsMade + 1;
    const result = await this.db.transaction(async (tx) => {
      const {
        rows: [task],
      } = await tx.query<DeliveryTask>(
        'SELECT generation,status,sale_id AS "saleId",type FROM deliveries WHERE id=$1 FOR UPDATE',
        [deliveryId],
      );
      if (task?.generation !== generation || task.status !== 'pending') return null;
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
        const pdf = await renderReceipt(await readReceipt(tx, sale, task.type));
        const subject = task.type === 'ticket' ? 'Votre ticket de caisse' : 'Votre facture';
        const info = await this.mailer?.sendMail({
          attachments: [
            {
              content: pdf,
              contentType: 'application/pdf',
              filename: `${task.type}-${task.saleId}.pdf`,
            },
          ],
          from,
          messageId: `<${deliveryId}-${generation}@checkoff.local>`,
          subject,
          text: 'Votre document Checkoff est en pièce jointe.',
          to: { address: card.email, name: '' },
        });
        if (!info?.accepted.length) throw new Error('SMTP rejected the recipient.');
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
        return missing ? null : message;
      }
      await tx.query(
        "UPDATE deliveries SET status='sent', attempts=$2, sent_at=now(), last_error=null, worker_instance=$3 WHERE id=$1",
        [deliveryId, attempt, instanceId()],
      );
      return null;
    });
    if (result) throw new Error(result);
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

@Module({ providers: [Database, JobRunner] })
export class JobsModule {}
