import { afterEach, expect, it, vi } from 'vitest';

import { readScale, scaleUrl } from './api.js';

const message = 'data: {"grams":120,"stable":true,"touching":true}\n\n';

function events(): Response {
  return new Response(message, { headers: { 'Content-Type': 'text/event-stream' } });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it('relaie la balance par la passerelle quand Safari refuse la lecture directe en local', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockRejectedValueOnce(new TypeError('Load failed'))
    .mockResolvedValueOnce(events());
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('location', { hostname: 'localhost' });
  const onReading = vi.fn();

  await readScale(onReading, new AbortController().signal, 'checkout-jwt');

  expect(request.mock.calls.map(([url]) => url)).toEqual([scaleUrl, '/scale/events']);
  expect(new Headers(request.mock.calls[1]?.[1]?.headers).get('authorization')).toBe(
    'Bearer checkout-jwt',
  );
  expect(onReading).toHaveBeenCalledWith({ grams: 120, stable: true, touching: true });
});

it('ne lit jamais le trackpad du serveur depuis une caisse en ligne', async () => {
  const request = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch'));
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('location', { hostname: 'caisse.exemple.fr' });

  await expect(
    readScale(vi.fn(), new AbortController().signal, 'checkout-jwt'),
  ).rejects.toBeInstanceOf(TypeError);
  expect(request).toHaveBeenCalledOnce();
});
