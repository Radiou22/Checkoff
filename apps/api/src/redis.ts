import { Redis } from 'ioredis';

import { required } from '@checkoff/infra';

export class SharedRedis {
  readonly client = new Redis(required('REDIS_URL'), {
    commandTimeout: 2000,
    maxRetriesPerRequest: 1,
  });

  onApplicationShutdown(): void {
    this.client.disconnect();
  }
}
