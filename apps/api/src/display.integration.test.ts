import { afterAll, beforeAll, expect, it } from 'vitest';

import type { DisplayPairing, DisplayView, Sale } from '@checkoff/contracts';

import type { TestApi } from './testing.js';
import { errorCode, startApi } from './testing.js';

/** Flux du téléphone : vues reçues au fil de l'eau. */
interface DisplayStream {
  next: () => Promise<DisplayView | null>;
  stop: () => Promise<void>;
}

let api: TestApi;
let admin: string;
let cashier: string;

beforeAll(async () => {
  api = await startApi('display', 13);
  admin = await api.login();
  const login = { password: 'caissier-password', username: 'caisse.afficheur' };
  await api.request('/api/users', { body: login, method: 'POST', token: admin });
  cashier = await api.login(login.username, login.password);
});

afterAll(async () => {
  await api.close();
});

async function follow(token: string): Promise<DisplayStream> {
  const response = await api.request('/api/display/events', { token });
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  if (!response.body) throw new Error('Flux SSE sans corps.');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  return {
    next: async () => {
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
        if (block.startsWith('data: ')) return JSON.parse(block.slice(6)) as DisplayView;
      }
    },
    stop: () => reader.cancel(),
  };
}

async function pair(token = cashier): Promise<DisplayPairing> {
  const response = await api.request('/api/displays', { method: 'POST', token });
  expect(response.status).toBe(201);
  return (await response.json()) as DisplayPairing;
}

it('suit en direct la vente de la caisse appairée, sans rien d’autre', async () => {
  const { token } = await pair();
  expect(token).toMatch(/^ckd_/u);
  const phone = await follow(token);
  // Aucune vente encore : l'écran d'accueil du magasin.
  expect(await phone.next()).toEqual({ sale: null, store: 'Checkoff test' });

  const opened = await api.request('/api/checkouts', { method: 'POST', token: cashier });
  const sale = (await opened.json()) as Sale;
  expect(await phone.next()).toMatchObject({ sale: { id: sale.id, lines: [], status: 'open' } });

  await api.request(`/api/checkouts/${sale.id}/lines/3760123456789`, {
    body: { quantity: 2 },
    method: 'PUT',
    token: cashier,
  });
  const scanned = await phone.next();
  expect(scanned?.sale?.lines).toEqual([
    expect.objectContaining({ gencod: '3760123456789', quantity: 2, soldByWeight: false }),
  ]);
  expect(scanned?.sale?.totalCents).toBe(scanned?.sale?.lines[0]?.totalCents);

  await api.request(`/api/checkouts/${sale.id}/finalize`, {
    body: { method: 'card', tenderedCents: scanned?.sale?.totalCents },
    method: 'POST',
    token: cashier,
  });
  const paid = await phone.next();
  expect(paid?.sale).toMatchObject({ changeCents: 0, status: 'paid' });
  expect(paid?.sale?.paidAt).not.toBeNull();
  // Ni référence de paiement, ni client : seulement les articles et les montants.
  expect(Object.keys(paid?.sale ?? {}).toSorted((a, b) => a.localeCompare(b))).toEqual([
    'changeCents',
    'id',
    'itemCount',
    'lines',
    'paidAt',
    'status',
    'totalCents',
  ]);
  await phone.stop();

  const snapshot = await api.request('/api/display', { token });
  expect(await snapshot.json()).toEqual(paid);
});

it('n’ouvre au téléphone que son écran, et le perd à la dissociation', async () => {
  const { token } = await pair();
  // Ni la caisse, ni les ventes, ni le temps réel du caissier.
  for (const path of ['/api/checkouts', '/api/events', '/api/auth/me', '/api/displays']) {
    expect((await api.request(path, { token })).status).toBe(401);
  }
  // Une session n'ouvre pas l'écran du client.
  expect(await errorCode(await api.request('/api/display', { token: cashier }))).toBe(
    'display_required',
  );

  // Un autre caissier ne voit pas cette caisse.
  const other = await pair(admin);
  const view = (await (
    await api.request('/api/display', { token: other.token })
  ).json()) as DisplayView;
  expect(view.sale).toBeNull();

  const phone = await follow(token);
  await phone.next();
  const unpaired = await api.request('/api/displays', { method: 'DELETE', token: cashier });
  expect(unpaired.status).toBe(204);
  expect(await phone.next()).toBeNull();
  expect(await errorCode(await api.request('/api/display', { token }))).toBe(
    'invalid_display_token',
  );
  // La dissociation ne touche que les téléphones de cette caisse.
  expect((await api.request('/api/display', { token: other.token })).status).toBe(200);
});
