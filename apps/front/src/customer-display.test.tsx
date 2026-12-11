import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { DisplayView } from '@checkoff/contracts';

import { CustomerDisplay, takeToken, thanksMs } from './customer-display.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  localStorage.clear();
});

const saleId = '00000000-0000-4000-8000-0000000000c1';

function view(sale: null | Partial<NonNullable<DisplayView['sale']>>): DisplayView {
  return {
    sale:
      sale === null
        ? null
        : {
            changeCents: null,
            id: saleId,
            itemCount: 0,
            lines: [],
            paidAt: null,
            status: 'open',
            totalCents: 0,
            ...sale,
          },
    store: 'Épicerie des Lilas',
  };
}

/** Réponse SSE du serveur : les vues données, puis le flux reste ouvert. */
function events(...views: DisplayView[]): Response {
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const item of views)
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(item)}\n\n`));
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}

function serve(...views: DisplayView[]) {
  const request = vi.fn((_path: string, _init?: RequestInit) => Promise.resolve(events(...views)));
  vi.stubGlobal('fetch', request);
  return request;
}

const basket = {
  itemCount: 3,
  lines: [
    {
      gencod: '3760123456789',
      name: 'Confiture de fraises',
      quantity: 2,
      soldByWeight: false,
      totalCents: 498,
      unitPriceCents: 249,
    },
    {
      gencod: '0200001000000',
      name: 'Tomates grappe',
      quantity: 742,
      soldByWeight: true,
      totalCents: 296,
      unitPriceCents: 399,
    },
  ],
  totalCents: 794,
};

it('prend le jeton du QR code, le garde et le retire de l’adresse', () => {
  history.replaceState(null, '', '/afficheur#ckd_abc-123');
  expect(takeToken()).toBe('ckd_abc-123');
  expect(location.hash).toBe('');
  expect(location.pathname).toBe('/afficheur');
  // Rechargement de la page : le téléphone reste relié.
  expect(takeToken()).toBe('ckd_abc-123');
});

it('invite à scanner le QR code sans jeton', () => {
  render(<CustomerDisplay token={null} />);
  expect(
    screen.getByText('Scanne le QR code affiché à la caisse pour suivre tes achats.'),
  ).toBeDefined();
});

it('montre les articles et le total de la caisse, avec le jeton d’afficheur', async () => {
  const request = serve(view(null), view(basket));
  render(<CustomerDisplay token="ckd_abc" />);
  expect(await screen.findByText('Confiture de fraises')).toBeDefined();
  expect(screen.getByRole('heading', { name: 'Épicerie des Lilas' })).toBeDefined();
  expect(screen.getByText(/^2 × 2,49/u)).toBeDefined();
  expect(screen.getByText(/^0,742 kg × 3,99.*\/kg$/u)).toBeDefined();
  expect(screen.getByText('Total (3 articles)')).toBeDefined();
  expect(screen.getByText(/^7,94/u)).toBeDefined();
  const [path, init] = request.mock.calls[0] ?? [];
  expect(path).toBe('/api/display/events');
  expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ckd_abc');
});

it('remercie après le paiement, puis revient à l’accueil', async () => {
  // Payée il y a presque deux minutes : le remerciement s'efface une demi-seconde plus tard.
  const paidAt = new Date(Date.now() - thanksMs + 500).toISOString();
  serve(view({ ...basket, changeCents: 206, paidAt, status: 'paid' }));
  render(<CustomerDisplay token="ckd_abc" />);
  expect((await screen.findByRole('status')).textContent).toMatch(
    /^Merci de votre visite ! Monnaie rendue : 2,06/u,
  );
  expect(await screen.findByText('Bienvenue !', {}, { timeout: 3000 })).toBeDefined();
});

it('accueille le client tant que la vente est vide', async () => {
  serve(view({}));
  render(<CustomerDisplay token="ckd_abc" />);
  expect(await screen.findByText('Bienvenue !')).toBeDefined();
});

it('oublie un jeton dissocié', async () => {
  localStorage.setItem('checkoff:display', 'ckd_old');
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(Response.json({}, { status: 401 }))),
  );
  render(<CustomerDisplay token="ckd_old" />);
  expect(
    await screen.findByText(
      'Ce téléphone n’est plus relié à la caisse. Scanne un nouveau QR code pour le relier.',
    ),
  ).toBeDefined();
  expect(localStorage.getItem('checkoff:display')).toBeNull();
});

it('signale une coupure et se reconnecte', async () => {
  let calls = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      calls += 1;
      return calls === 1
        ? Promise.reject(new TypeError('Failed to fetch'))
        : serve(view(basket))('');
    }),
  );
  render(<CustomerDisplay token="ckd_abc" />);
  expect((await screen.findByRole('status')).textContent).toBe('Connexion perdue, reconnexion…');
  await waitFor(
    () => {
      expect(screen.getByText('Confiture de fraises')).toBeDefined();
    },
    { timeout: 4000 },
  );
});
