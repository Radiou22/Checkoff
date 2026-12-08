import { afterEach, expect, it, vi } from 'vitest';

import type { LiveEvent } from '@checkoff/contracts';

import { ApiError, checkoutApi, readEvents } from './api.js';
import { createLive, follow } from './live.js';

const stockEvent: LiveEvent = {
  stock: { available: 3, gencod: '3760123456789', onHand: 3, reserved: 0 },
  type: 'stock',
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('découpe les messages SSE et garde le message incomplet pour la suite', () => {
  const data = `data: ${JSON.stringify(stockEvent)}`;
  const { events, rest } = readEvents(
    `retry: 3000\r\n\r\n: ping\n\n${data}\n\ndata: {pas du json\n\ndata: {"type":"inconnu"}\n\n${data.slice(0, 12)}`,
  );
  expect(events).toEqual([stockEvent]);
  expect(rest).toBe(data.slice(0, 12));
  expect(readEvents(rest + data.slice(12) + '\n\n').events).toEqual([stockEvent]);
});

it('lit le flux avec le jeton en en-tête et refuse une session terminée', async () => {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const text = `data: ${JSON.stringify(stockEvent)}\n\n`;
      const bytes = new TextEncoder().encode(text);
      // Un évènement coupé en deux paquets réseau.
      controller.enqueue(bytes.slice(0, 10));
      controller.enqueue(bytes.slice(10));
      controller.close();
    },
  });
  const request = vi
    .fn<(path: string, init?: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(new Response(body))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  vi.stubGlobal('fetch', request);
  const api = checkoutApi('jeton');
  const received: LiveEvent[] = [];

  await api.events((event) => received.push(event), new AbortController().signal);
  expect(received).toEqual([stockEvent]);
  expect(new Headers(request.mock.calls[0]?.[1]?.headers).get('authorization')).toBe(
    'Bearer jeton',
  );
  await expect(api.events(vi.fn(), new AbortController().signal)).rejects.toMatchObject({
    status: 401,
  });
});

it('diffuse aux abonnés jusqu’à leur désabonnement', () => {
  const live = createLive();
  const listener = vi.fn();
  const unsubscribe = live.subscribe(listener);
  live.emit(stockEvent);
  unsubscribe();
  live.emit(stockEvent);
  expect(listener).toHaveBeenCalledTimes(1);
});

it('se reconnecte avec un délai croissant et s’arrête quand la session a pris fin', async () => {
  vi.useFakeTimers();
  const live = createLive();
  const onExpired = vi.fn();
  const open = vi
    .fn<(onEvent: (event: LiveEvent) => void, signal: AbortSignal) => Promise<void>>()
    .mockRejectedValueOnce(new Error('réseau'))
    .mockImplementationOnce((onEvent) => {
      onEvent(stockEvent);
      return Promise.resolve();
    })
    .mockRejectedValueOnce(new ApiError(401, 'Session terminée.'));
  const listener = vi.fn();
  live.subscribe(listener);

  const running = follow(open, live, new AbortController().signal, onExpired);
  await vi.advanceTimersByTimeAsync(1999);
  expect(open).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(open).toHaveBeenCalledTimes(2);
  expect(listener).toHaveBeenCalledWith(stockEvent);
  // Fin normale du flux : reconnexion au délai de base.
  await vi.advanceTimersByTimeAsync(1000);
  await running;
  expect(open).toHaveBeenCalledTimes(3);
  expect(onExpired).toHaveBeenCalledOnce();
});

it('cesse de se reconnecter à la déconnexion', async () => {
  const controller = new AbortController();
  const open = vi.fn(async (_onEvent: unknown, signal: AbortSignal) => {
    await new Promise((resolve) => {
      signal.addEventListener('abort', resolve);
    });
    throw new DOMException('Annulé', 'AbortError');
  });
  const running = follow(open, createLive(), controller.signal, vi.fn());
  controller.abort();
  await running;
  expect(open).toHaveBeenCalledOnce();
});
