import { Redis } from 'ioredis';

import { required } from '@checkoff/infra';

/** Connexion Redis partagée par les instances d'un service (cache, quotas, sessions). */
export class SharedRedis {
  readonly client = new Redis(required('REDIS_URL'), {
    commandTimeout: 2000,
    maxRetriesPerRequest: 1,
  });

  onApplicationShutdown(): void {
    this.client.disconnect();
  }
}
