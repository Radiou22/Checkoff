import type { OnModuleDestroy } from '@nestjs/common';
import { Injectable } from '@nestjs/common';
import { Queue } from 'bullmq';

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
} from '@checkoff/infra';

/**
 * Rapports de clôture : l'API les lit dans PostgreSQL et dépose les demandes d'un administrateur
 * dans la file closing-report du job runner, qui calcule et envoie le rapport.
 */
@Injectable()
export class ReportsService implements OnModuleDestroy {
  private queue?: Queue<ClosingJob>;

  constructor(private readonly db: Database) {}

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
    this.queue ??= new Queue<ClosingJob>(closingQueueName, {
      connection: { ...redisConnection(), commandTimeout: 3000, maxRetriesPerRequest: 1 },
      defaultJobOptions: closingQueueOptions,
      prefix: queuePrefix,
    });
    try {
      await this.queue.add(
        'closing-report',
        { businessDate },
        { jobId: `closing-${businessDate}` },
      );
    } catch {
      throw new DomainError(
        503,
        'queue_unavailable',
        'La file des rapports est momentanément indisponible.',
      );
    }
    return { businessDate, status: 'queued' as const };
  }
}
