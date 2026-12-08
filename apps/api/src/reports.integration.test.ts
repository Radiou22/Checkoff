import { Queue } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { ClosingReport } from '@checkoff/contracts';
import type { ClosingJob } from '@checkoff/infra';
import {
  businessDateOf,
  closingQueueName,
  Database,
  queuePrefix,
  redisConnection,
} from '@checkoff/infra';

import type { TestApi } from './testing.js';
import { errorCode, startApi } from './testing.js';

let api: TestApi;
let admin: string;
let cashier: string;

const request = (businessDate: string, token = admin) =>
  api.request('/api/reports/closing', { body: { businessDate }, method: 'POST', token });

beforeAll(async () => {
  api = await startApi('reports', 9);
  admin = await api.login();
  await api.request('/api/users', {
    body: { password: 'caissier-password', username: 'caissier' },
    method: 'POST',
    token: admin,
  });
  cashier = await api.login('caissier', 'caissier-password');
});

afterAll(async () => {
  await api.close();
});

describe('rapports de clôture', () => {
  it('dépose une seule demande par journée dans la file du job runner', async () => {
    const accepted = await request('2026-03-10');
    expect(accepted.status).toBe(202);
    expect(await accepted.json()).toEqual({ businessDate: '2026-03-10', status: 'queued' });
    expect((await request('2026-03-10')).status).toBe(202);

    const queue = new Queue<ClosingJob>(closingQueueName, {
      connection: redisConnection(),
      prefix: queuePrefix,
    });
    try {
      expect(await queue.getWaitingCount()).toBe(1);
      expect((await queue.getJob('closing-2026-03-10'))?.data).toEqual({
        businessDate: '2026-03-10',
      });
    } finally {
      await queue.close();
    }
  });

  it('refuse une journée future, une date invalide et un caissier', async () => {
    const tomorrow = businessDateOf(Date.now() + 2 * 86_400_000);
    expect(await errorCode(await request(tomorrow))).toBe('closing_date_future');
    expect(await errorCode(await request('10/03/2026'))).toBe('invalid_input');
    expect((await request('2026-03-10', cashier)).status).toBe(403);
    expect((await api.request('/api/reports/closing', { token: cashier })).status).toBe(403);
  });

  it('liste les rapports enregistrés, du plus récent au plus ancien, par pages', async () => {
    const db = new Database();
    try {
      for (let day = 1; day <= 32; day += 1) {
        await db.pool.query(
          `INSERT INTO closing_reports (business_date, sales_count, item_count, net_cents, vat_cents,
             total_cents, vat_breakdown, by_method, sent_at)
           VALUES ('2025-12-31'::date + $1::int, 1, 2, 455, 25, 480, '[{"amountCents":25,"rateBps":550}]',
             '{"card":480,"cash":0}', now())`,
          [day],
        );
      }
    } finally {
      await db.onApplicationShutdown();
    }
    const first = (await (await api.request('/api/reports/closing', { token: admin })).json()) as {
      items: ClosingReport[];
      nextAfter: null | string;
    };
    expect(first.items).toHaveLength(31);
    expect(first.items[0]).toMatchObject({
      businessDate: '2026-02-01',
      byMethod: { card: 480, cash: 0 },
      salesCount: 1,
      totalCents: 480,
    });
    expect(first.nextAfter).toBe('2026-01-02');
    const second = (await (
      await api.request('/api/reports/closing?after=2026-01-02', { token: admin })
    ).json()) as { items: ClosingReport[]; nextAfter: null | string };
    expect(second.items.map(({ businessDate }) => businessDate)).toEqual(['2026-01-01']);
    expect(second.nextAfter).toBeNull();
  });
});
