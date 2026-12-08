import type { OnModuleDestroy } from '@nestjs/common';
import { Injectable } from '@nestjs/common';
import { Queue } from 'bullmq';

import type { Actor } from '@checkoff/contracts';
import { DomainError } from '@checkoff/contracts';
import type { ClosingJob } from '@checkoff/infra';
import {
  businessDateOf,
  closingQueueName,
  closingQueueOptions,
  Database,
  queuePrefix,
  readClosingReports,
  redisConnection,
  storeTimeZone,
} from '@checkoff/infra';

import { UsersClient } from './clients.js';

const queueUnavailable = () =>
  new DomainError(503, 'queue_unavailable', 'La file des rapports est momentanément indisponible.');

/**
 * Rapports de clôture : l'API les lit dans PostgreSQL et dépose dans la file closing-report du job
 * runner les demandes d'un administrateur et les clôtures de caisse. Le job runner calcule le
 * rapport et le fait envoyer.
 */
@Injectable()
export class ReportsService implements OnModuleDestroy {
  private queue?: Queue<ClosingJob>;

  constructor(
    private readonly db: Database,
    private readonly users: UsersClient,
  ) {}

  /**
   * Clôture la caisse de l'acteur : la période commence à sa clôture précédente, ou au début de la
   * journée du magasin. La clôture et sa tâche sont enregistrées ensemble, puis la session prend fin.
   */
  async closeRegister(actor: Actor) {
    const queue = this.closingQueue();
    const closing = await this.db.transaction(async (tx) => {
      // Deux clôtures simultanées d'un même caissier se suivent au lieu de se chevaucher.
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`register:${actor.id}`]);
      const pending = await tx.query(
        `SELECT 1 FROM sales
         WHERE cashier_id=$1 AND paid_at IS NULL AND checkout_started_at IS NOT NULL LIMIT 1`,
        [actor.id],
      );
      if (pending.rowCount)
        throw new DomainError(
          409,
          'checkout_pending',
          'Un encaissement est en cours : termine-le avant de clôturer la caisse.',
        );
      const {
        rows: [row],
      } = await tx.query<{ closedAt: Date; id: string; openedAt: Date }>(
        `INSERT INTO register_closings (cashier_id, cashier_username, opened_at, closed_at)
         SELECT $1, $2, GREATEST(
             (SELECT max(closed_at) FROM register_closings WHERE cashier_id=$1),
             (clock_timestamp() AT TIME ZONE $3)::date::timestamp AT TIME ZONE $3),
           clock_timestamp()
         RETURNING id, opened_at AS "openedAt", closed_at AS "closedAt"`,
        [actor.id, actor.username, storeTimeZone()],
      );
      if (!row) throw new Error('Register closing was not saved.');
      // Sans tâche déposée, la clôture est annulée : la période reste ouverte pour un nouvel essai.
      await queue
        .add('register-closing', { registerClosingId: row.id }, { jobId: `register-${row.id}` })
        .catch(() => {
          throw queueUnavailable();
        });
      return row;
    });
    await this.users.end(actor.sessionId);
    return {
      closedAt: closing.closedAt.toISOString(),
      id: closing.id,
      openedAt: closing.openedAt.toISOString(),
      status: 'queued' as const,
    };
  }

  list(after?: string) {
    return readClosingReports(this.db.pool, after);
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue?.close();
  }

  /** Une demande en attente pour la même journée n'est déposée qu'une fois (jobId fixe). */
  async request(businessDate: string) {
    if (businessDate > businessDateOf(Date.now()))
      throw new DomainError(400, 'closing_date_future', 'Cette journée n’a pas encore commencé.');
    try {
      await this.closingQueue().add(
        'closing-report',
        { businessDate },
        { jobId: `closing-${businessDate}` },
      );
    } catch {
      throw queueUnavailable();
    }
    return { businessDate, status: 'queued' as const };
  }

  private closingQueue(): Queue<ClosingJob> {
    this.queue ??= new Queue<ClosingJob>(closingQueueName, {
      connection: { ...redisConnection(), commandTimeout: 3000, maxRetriesPerRequest: 1 },
      defaultJobOptions: closingQueueOptions,
      prefix: queuePrefix,
    });
    return this.queue;
  }
}
