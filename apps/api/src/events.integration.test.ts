import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { LiveEvent, PublishedEvent } from '@checkoff/contracts';
import { eventsChannel, redisConnection } from '@checkoff/infra';

import type { TestApi } from './testing.js';
import { startApi } from './testing.js';

/** Flux SSE ouvert par un test : lit les évènements `data:` au fil de l'eau. */
interface Stream {
  /** Prochain évènement qui satisfait le filtre, ou null si le flux se ferme avant. */
  next: (match: (event: LiveEvent) => boolean) => Promise<LiveEvent | null>;
  stop: () => Promise<void>;
}

const gencod = '00077001';

let api: TestApi;
let admin: string;
let publisher: Redis;

async function open(token: string): Promise<Stream> {
  const response = await api.request('/api/events', { token });
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  if (!response.body) throw new Error('Flux SSE sans corps.');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  return {
    next: async (match) => {
      for (;;) {
        const end = buffer.indexOf('\n\n');
        if (end === -1) {
          const { done, value } = await reader.read();
          if (done) return null;
          buffer += value;
          continue;
        }
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (!block.startsWith('data: ')) continue;
        const event = JSON.parse(block.slice(6)) as LiveEvent;
        if (match(event)) return event;
      }
    },
    stop: () => reader.cancel(),
  };
}

const publish = (message: PublishedEvent) =>
  publisher.publish(eventsChannel, JSON.stringify(message));

const isStock = (event: LiveEvent) => event.type === 'stock' && event.stock.gencod === gencod;

/** Envoi de justificatif annoncé pour la vente d'un caissier. */
const delivery = (saleId: string, cashierId: string): PublishedEvent => ({
  cashierId,
  event: {
    delivery: {
      attempts: 1,
      id: saleId,
      lastError: null,
      sentAt: new Date().toISOString(),
      status: 'sent',
      workerInstance: 'test',
    },
    documentType: 'ticket',
    saleId,
    type: 'delivery',
  },
});

beforeAll(async () => {
  api = await startApi('events', 11);
  publisher = new Redis(redisConnection());
  admin = await api.login();
  await api.request('/api/users', {
    body: { password: 'caissier-password', username: 'caissier' },
    method: 'POST',
    token: admin,
  });
  await api.request('/api/articles', {
    body: {
      brand: 'Verger',
      category: 'Fruits',
      gencod,
      name: 'Poires',
      unitPriceCents: 320,
      vatRateBps: 550,
    },
    method: 'POST',
    token: admin,
  });
});

afterAll(async () => {
  publisher.disconnect();
  await api.close();
});

describe('évènements temps réel', () => {
  it('refuse un flux sans session', async () => {
    expect((await api.request('/api/events')).status).toBe(401);
  });

  it('diffuse le stock corrigé à toutes les sessions', async () => {
    const cashier = await open(await api.login('caissier', 'caissier-password'));
    try {
      const received = cashier.next(isStock);
      const updated = await api.request(`/api/stock/${gencod}`, {
        body: { expectedOnHand: 0, onHand: 9 },
        method: 'PUT',
        token: admin,
      });
      expect(updated.status).toBe(200);
      expect(await received).toEqual({
        stock: { available: 9, gencod, onHand: 9, reserved: 0 },
        type: 'stock',
      });
    } finally {
      await cashier.stop();
    }
  });

  it("réserve le suivi d'un envoi au caissier de la vente et aux administrateurs", async () => {
    const token = await api.login('caissier', 'caissier-password');
    const { id } = (await (await api.request('/api/auth/me', { token })).json()) as { id: string };
    const cashier = await open(token);
    const watcher = await open(admin);
    const other = crypto.randomUUID();
    const own = crypto.randomUUID();
    try {
      const forCashier = cashier.next((event) => event.type === 'delivery');
      const forAdmin = watcher.next((event) => event.type === 'delivery');
      // L'envoi d'un autre caissier passe en premier : seul l'administrateur le reçoit.
      await publish(delivery(other, crypto.randomUUID()));
      await publish(delivery(own, id));
      expect(await forCashier).toMatchObject({ saleId: own });
      expect(await forAdmin).toMatchObject({ saleId: other });
    } finally {
      await cashier.stop();
      await watcher.stop();
    }
  });

  it('ignore un message invalide sans couper le flux', async () => {
    const stream = await open(admin);
    try {
      const received = stream.next(isStock);
      await publisher.publish(eventsChannel, '{pas du json');
      await publisher.publish(eventsChannel, JSON.stringify({ cashierId: null, event: {} }));
      await publish({
        cashierId: null,
        event: { stock: { available: 1, gencod, onHand: 1, reserved: 0 }, type: 'stock' },
      });
      expect(await received).toMatchObject({ stock: { onHand: 1 } });
    } finally {
      await stream.stop();
    }
  });

  it('ferme le flux quand la session prend fin', async () => {
    const token = await api.login('caissier', 'caissier-password');
    const stream = await open(token);
    const ended = stream.next(() => false);
    expect((await api.request('/api/auth/logout', { method: 'POST', token })).status).toBe(204);
    expect(await ended).toBeNull();
  });
});
