import type { redisConnection } from '@checkoff/infra';

export type Connection = ReturnType<typeof redisConnection>;

/**
 * Rôle d'une instance (WORKER_MODE) : `dispatch` publie dans les files (outbox, planification),
 * `email` traite les tâches, `both` fait les deux.
 */
export type WorkerMode = 'both' | 'dispatch' | 'email';

/** Une file BullMQ du job runner : démarrée seulement si JOB_QUEUES la sélectionne. */
export interface JobHandler {
  start(connection: Connection, mode: WorkerMode): Promise<void> | void;
  stop(): Promise<void>;
}
