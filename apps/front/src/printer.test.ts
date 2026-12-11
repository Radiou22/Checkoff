import { afterEach, describe, expect, it, vi } from 'vitest';

import { printerUrl, sendToPrinter } from './api.js';

const ticket = new Blob([new Uint8Array([0x1b, 0x40])]);

afterEach(() => {
  vi.unstubAllGlobals();
});

function onPage(hostname: string): void {
  vi.stubGlobal('location', { hostname });
}

describe('imprimante de tickets du poste', () => {
  it('envoie le ticket brut à l’imprimante locale, sans le jeton de session', async () => {
    onPage('caisse.exemple.fr');
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);

    await sendToPrinter(ticket, 'jeton');
    expect(fetch).toHaveBeenCalledWith(
      printerUrl,
      expect.objectContaining({
        body: ticket,
        headers: { 'Content-Type': 'application/octet-stream' },
        method: 'POST',
      }),
    );
  });

  it('passe par la passerelle en local quand le navigateur bloque l’adresse locale', async () => {
    onPage('localhost');
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Load failed'))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);

    await sendToPrinter(ticket, 'jeton');
    expect(fetch).toHaveBeenLastCalledWith(
      '/printer/print',
      expect.objectContaining({
        headers: { Authorization: 'Bearer jeton', 'Content-Type': 'application/octet-stream' },
      }),
    );
  });

  it('signale une imprimante injoignable ou qui refuse le ticket', async () => {
    onPage('caisse.exemple.fr');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(sendToPrinter(ticket, 'jeton')).rejects.toThrow(
      'Imprimante de tickets injoignable sur ce poste.',
    );

    onPage('127.0.0.1');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(sendToPrinter(ticket, 'jeton')).rejects.toThrow('injoignable');

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 502 })),
    );
    await expect(sendToPrinter(ticket, 'jeton')).rejects.toThrow(
      'L’imprimante n’a pas pu imprimer le ticket.',
    );

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 403 })),
    );
    await expect(sendToPrinter(ticket, 'jeton')).rejects.toThrow('injoignable');
  });
});
