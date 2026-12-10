import 'reflect-metadata';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { PublishedEvent, Stock } from '@checkoff/contracts';
import { eventsChannel, redisConnection } from '@checkoff/infra';
import type { TestService } from '@checkoff/service/testing';
import { errorCode, startTestService } from '@checkoff/service/testing';
import { resetDatabase, resetRedis, testEnvironment } from '@checkoff/testing';

import { StockModule } from './stock.js';

const apples = '3760123456789';
const bread = '3760123456796';
const otherSale = '9f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f';
let stock: TestService;
let subscriber: Redis;
/** Stocks annoncés en temps réel par le service pendant les tests. */
const announced: PublishedEvent[] = [];

async function onHand(gencod: string): Promise<number> {
  const response = await stock.request(`/internal/stock/${gencod}`);
  return ((await response.json()) as Stock).onHand;
}

function set(gencod: string, value: number, expectedOnHand: number) {
  return stock.request(`/internal/stock/${gencod}`, {
    body: { expectedOnHand, onHand: value },
    method: 'PUT',
  });
}

function exit(saleId: string, lines: { gencod: string; quantity: number }[]) {
  return stock.request(`/internal/exits/${saleId}`, { body: { lines }, method: 'PUT' });
}

beforeAll(async () => {
  Object.assign(process.env, testEnvironment);
  await resetDatabase('stock');
  await resetRedis(12);
  subscriber = new Redis(redisConnection());
  subscriber.on('message', (_channel: string, message: string) => {
    announced.push(JSON.parse(message) as PublishedEvent);
  });
  await subscriber.subscribe(eventsChannel);
  stock = await startTestService(StockModule);
});

afterAll(async () => {
  subscriber.disconnect();
  await stock.close();
});

describe('service stock', () => {
  it('lit et pagine les stocks du jeu de démonstration', async () => {
    expect(await stock.request('/health', { token: null })).toHaveProperty('status', 200);
    const page = (await (await stock.request('/internal/stock')).json()) as { items: Stock[] };
    expect(page.items.length).toBeGreaterThan(0);
    const next = await stock.request(`/internal/stock?after=${apples}`);
    const rest = (await next.json()) as { items: Stock[]; nextAfter: null | string };
    expect(rest.items[0]?.gencod).toBe(bread);
    expect(rest.nextAfter).toBeNull();
    expect(await errorCode(await stock.request('/internal/stock/00000000'))).toBe(
      'article_not_found',
    );
  });

  it('initialise un stock à zéro une seule fois', async () => {
    const created = await stock.request('/internal/stock/3017620422003', { method: 'POST' });
    expect(await created.json()).toMatchObject({ available: 0, onHand: 0, reserved: 0 });
    expect(await set('3017620422003', 4, 0)).toHaveProperty('status', 200);
    const again = await stock.request('/internal/stock/3017620422003', { method: 'POST' });
    expect(await again.json()).toMatchObject({ onHand: 4 });
  });

  it('retire le stock d’un article supprimé, même si l’appel est rejoué', async () => {
    await stock.request('/internal/stock/3017620422010', { method: 'POST' });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const removed = await stock.request('/internal/stock/3017620422010', { method: 'DELETE' });
      expect(removed.status).toBe(204);
    }
    expect(await errorCode(await stock.request('/internal/stock/3017620422010'))).toBe(
      'article_not_found',
    );
  });

  it('refuse une correction si la quantité affichée a changé', async () => {
    const current = await onHand(apples);
    expect(await errorCode(await set(apples, 5, current + 1))).toBe('stock_changed');
    expect(await (await set(apples, 20, current)).json()).toMatchObject({ onHand: 20 });
    expect(await errorCode(await set('00000000', 1, 0))).toBe('article_not_found');
  });

  it('contrôle la disponibilité sans rien modifier', async () => {
    const available = (lines: { gencod: string; quantity: number }[]) =>
      stock.request('/internal/availability', {
        body: { lines, saleId: otherSale },
        method: 'POST',
      });
    expect((await available([{ gencod: apples, quantity: 20 }])).status).toBe(204);
    expect(await errorCode(await available([{ gencod: apples, quantity: 21 }]))).toBe(
      'insufficient_stock',
    );
    expect(await errorCode(await available([{ gencod: '00000000', quantity: 1 }]))).toBe(
      'insufficient_stock',
    );
    const empty = await stock.request('/internal/availability', {
      body: { lines: [], saleId: otherSale },
      method: 'POST',
    });
    expect(await errorCode(empty)).toBe('invalid_input');
  });

  it('sort les articles d’une vente une seule fois, même si l’appel est rejoué', async () => {
    const saleId = '6e17c002-fd9d-4271-8204-a19aad5813bc';
    const lines = [
      { gencod: apples, quantity: 2 },
      { gencod: bread, quantity: 1 },
    ];
    const breadBefore = await onHand(bread);
    announced.length = 0;
    expect((await exit(saleId, lines)).status).toBe(204);
    expect((await exit(saleId, lines)).status).toBe(204);
    expect(await onHand(apples)).toBe(18);
    expect(await onHand(bread)).toBe(breadBefore - 1);
    // Une annonce par article sorti, à tous les postes ; la vente rejouée n'en refait pas.
    await expect.poll(() => announced.length).toBe(2);
    expect(announced).toContainEqual({
      cashierId: null,
      event: { stock: { available: 18, gencod: apples, onHand: 18, reserved: 0 }, type: 'stock' },
    });
    expect(
      new Set(announced.map(({ event }) => (event.type === 'stock' ? event.stock.gencod : null))),
    ).toEqual(new Set([apples, bread]));

    // Encaissement rejoué après une réponse perdue : la vente garde les articles déjà sortis,
    // quel que soit l'ordre des lignes, mais seulement ceux-là.
    const replay = (replayed: { gencod: string; quantity: number }[]) =>
      stock.request('/internal/availability', {
        body: { lines: replayed, saleId },
        method: 'POST',
      });
    expect((await replay(lines.toReversed())).status).toBe(204);
    expect((await exit(saleId, lines.toReversed())).status).toBe(204);
    const other = [{ gencod: apples, quantity: 1000 }];
    const refused = await replay(other);
    expect(refused.status).toBe(409);
    expect(await errorCode(refused)).toBe('stock_exit_mismatch');
    expect(await errorCode(await exit(saleId, other))).toBe('stock_exit_mismatch');
    expect(await onHand(apples)).toBe(18);
  });

  it('ne sort rien quand une ligne manque, et accepte la vente une fois le stock revenu', async () => {
    const saleId = '0b6c0a2c-5a43-4b0e-9f6e-2d4f1f0f0a11';
    const lines = [
      { gencod: apples, quantity: 1 },
      { gencod: bread, quantity: 10_000 },
    ];
    expect(await errorCode(await exit(saleId, lines))).toBe('insufficient_stock');
    expect(await onHand(apples)).toBe(18);
    const breadNow = await onHand(bread);
    await set(bread, 10_000, breadNow);
    expect((await exit(saleId, lines)).status).toBe(204);
    expect(await onHand(apples)).toBe(17);
    expect(await onHand(bread)).toBe(0);
  });
});
