import { Queue } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { ClosingJob } from '@checkoff/infra';
import {
  closingQueueName,
  Database,
  queuePrefix,
  redisConnection,
  storeTimeZone,
} from '@checkoff/infra';

import type { TestApi } from './testing.js';
import { errorCode, startApi } from './testing.js';

interface Closed {
  closedAt: string;
  id: string;
  openedAt: string;
  status: string;
}

let api: TestApi;
let db: Database;
let cashierId: string;

const cashierLogin = () => api.login('caissiere', 'caissiere-password');

const close = (token: string) => api.request('/api/registers/close', { method: 'POST', token });

beforeAll(async () => {
  api = await startApi('registers', 10);
  db = new Database();
  const admin = await api.login();
  await api.request('/api/users', {
    body: { password: 'caissiere-password', username: 'caissiere' },
    method: 'POST',
    token: admin,
  });
  const me = (await (
    await api.request('/api/auth/me', { token: await cashierLogin() })
  ).json()) as {
    id: string;
  };
  cashierId = me.id;
});

afterAll(async () => {
  await db.onApplicationShutdown();
  await api.close();
});

describe('clôture de caisse', () => {
  it('ouvre la période au début de la journée, dépose le rapport et termine la session', async () => {
    const token = await cashierLogin();
    const response = await close(token);
    expect(response.status).toBe(202);
    const first = (await response.json()) as Closed;
    expect(first.status).toBe('queued');

    const {
      rows: [day],
    } = await db.pool.query<{ start: Date }>(
      'SELECT ($1::timestamptz AT TIME ZONE $2)::date::timestamp AT TIME ZONE $2 AS start',
      [first.closedAt, storeTimeZone()],
    );
    expect(first.openedAt).toBe(day?.start.toISOString());
    expect((await api.request('/api/auth/me', { token })).status).toBe(401);

    const queue = new Queue<ClosingJob>(closingQueueName, {
      connection: redisConnection(),
      prefix: queuePrefix,
    });
    try {
      expect((await queue.getJob(`register-${first.id}`))?.data).toEqual({
        registerClosingId: first.id,
      });
    } finally {
      await queue.close();
    }

    // La caisse suivante reprend là où la précédente s'est arrêtée.
    const second = (await (await close(await cashierLogin())).json()) as Closed;
    expect(second.openedAt).toBe(first.closedAt);
    expect(Date.parse(second.closedAt)).toBeGreaterThanOrEqual(Date.parse(first.closedAt));
  });

  it('refuse la clôture pendant un encaissement et garde la session', async () => {
    const token = await cashierLogin();
    const {
      rows: [sale],
    } = await db.pool.query<{ id: string }>(
      'INSERT INTO sales (cashier_id, checkout_started_at) VALUES ($1, now()) RETURNING id',
      [cashierId],
    );
    const closings = async () =>
      (await db.pool.query('SELECT 1 FROM register_closings WHERE cashier_id=$1', [cashierId]))
        .rowCount;
    const before = await closings();
    try {
      expect(await errorCode(await close(token))).toBe('checkout_pending');
      expect((await api.request('/api/auth/me', { token })).status).toBe(200);
      expect(await closings()).toBe(before);
    } finally {
      await db.pool.query('DELETE FROM sales WHERE id=$1', [sale?.id]);
    }
    expect((await close(token)).status).toBe(202);
  });

  it('refuse une clôture sans session', async () => {
    expect((await api.request('/api/registers/close', { method: 'POST' })).status).toBe(401);
  });
});
