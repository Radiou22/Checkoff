import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Injectable, Module } from '@nestjs/common';

import type { jobQueues } from '@checkoff/infra';
import { closingQueueName, Database, queueName, redisConnection } from '@checkoff/infra';

import { ClosingReports } from './closing.js';
import { ReceiptDeliveries } from './deliveries.js';
import type { JobHandler, WorkerMode } from './handler.js';

type QueueName = (typeof jobQueues)[number];

const modes = new Set<string>(['both', 'dispatch', 'email']);

/** WORKER_MODE : rôle de l'instance dans les files qu'elle traite. */
export function workerMode(value = process.env.WORKER_MODE || 'both'): WorkerMode {
  if (!modes.has(value)) throw new Error('WORKER_MODE invalide.');
  return value as WorkerMode;
}

/**
 * JOB_QUEUES : files traitées par l'instance, séparées par des virgules (toutes par défaut). Des
 * instances différentes peuvent ainsi se partager les types de tâches.
 */
export function selectedQueues(value = process.env.JOB_QUEUES): QueueName[] {
  const names = (value || `${queueName},${closingQueueName}`)
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const unknown = names.find((name) => name !== queueName && name !== closingQueueName);
  if (unknown !== undefined || names.length === 0)
    throw new Error(`JOB_QUEUES invalide : ${unknown ?? '(vide)'}.`);
  return [...new Set(names)] as QueueName[];
}

@Injectable()
export class JobRunner implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly started: JobHandler[] = [];

  constructor(
    private readonly deliveries: ReceiptDeliveries,
    private readonly closings: ClosingReports,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const mode = workerMode();
    const queues = selectedQueues();
    const connection = redisConnection();
    const handlers: Record<QueueName, JobHandler> = {
      [closingQueueName]: this.closings,
      [queueName]: this.deliveries,
    };
    for (const name of queues) {
      await handlers[name].start(connection, mode);
      this.started.push(handlers[name]);
    }
  }

  async onModuleDestroy(): Promise<void> {
    for (const handler of this.started) await handler.stop();
  }
}

@Module({ providers: [ClosingReports, Database, JobRunner, ReceiptDeliveries] })
export class JobsModule {}
