import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import type { Role, SaleSummary } from '@checkoff/contracts';
import { calculate } from '@checkoff/contracts';

import { App } from './app.js';

const userId = 'de305d54-75b4-431b-adb2-eb6b9e546014';
const saleId = '6e17c002-fd9d-4271-8204-a19aad5813bc';
const date = '2026-11-20T10:00:00.000Z';
const paid: SaleSummary = {
  cashierId: '7d1f5ad6-2f4c-4b39-9d6f-2d1a1b9a0c02',
  createdAt: date,
  id: saleId,
  loyaltyCode: null,
  paidAt: date,
  payment: null,
  pendingPayment: null,
  status: 'paid',
  totals: calculate([
    {
      brand: 'Verger',
      category: 'Fruits',
      gencod: '3760123456789',
      name: 'Pommes Pink Lady',
      quantity: 2,
      unitPriceCents: 240,
      vatRateBps: 550,
    },
  ]).totals,
};

/** API simulée pour un compte du rôle donné ; renvoie les appels reçus. */
function serve(role: Role, pdf: () => Response = () => new Response(new Blob(['%PDF']))) {
  const request = vi.fn(async (path: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? 'GET';
    if (path === '/api/auth/login')
      return Response.json(
        { expiresAt: date, token: 'jwt', user: { id: userId, role, username: 'compte' } },
        { status: 201 },
      );
    if (path === '/api/auth/logout') return new Response(null, { status: 204 });
    if (path === '/api/articles' || path === '/api/stock' || path === '/api/loyalty-cards')
      return Response.json({ items: [], nextAfter: null });
    if (path === '/api/checkouts' && method === 'GET')
      return Response.json({ items: [paid], nextAfter: null });
    if (path.startsWith(`/api/checkouts/${saleId}/documents/`)) return pdf();
    if (path === '/api/events') return new Response(new ReadableStream());
    throw new Error('Unexpected request: ' + method + ' ' + path);
  });
  vi.stubGlobal('fetch', request);
  return request;
}

function signIn() {
  render(<App />);
  fireEvent.change(screen.getByLabelText('Identifiant'), { target: { value: 'compte' } });
  fireEvent.change(screen.getByLabelText('Mot de passe'), { target: { value: 'test-password' } });
  fireEvent.click(screen.getByRole('button', { name: 'Se connecter' }));
}

afterEach(() => {
  cleanup();
  globalThis.history.replaceState(null, '', '/');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('ouvre les ventes au comptable, sans caisse, et télécharge un ticket', async () => {
  const request = serve('accountant');
  const revoke = vi.fn();
  vi.stubGlobal(
    'URL',
    Object.assign(URL, { createObjectURL: () => 'blob:pdf', revokeObjectURL: revoke }),
  );
  signIn();

  const list = await screen.findByRole('region', { name: 'Ventes de toutes les caisses' });
  expect(await within(list).findByText('4,80 €')).toBeTruthy();
  expect(globalThis.location.pathname).toBe('/ventes');
  expect(screen.queryByRole('navigation')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Clôturer la caisse' })).toBeNull();
  expect(screen.getByText(/Comptable · compte/u)).toBeTruthy();

  fireEvent.click(within(list).getByRole('button', { name: 'Ticket PDF' }));
  await waitFor(() => {
    expect(request).toHaveBeenCalledWith(
      `/api/checkouts/${saleId}/documents/ticket`,
      expect.objectContaining({ method: 'GET' }),
    );
  });

  fireEvent.click(screen.getByRole('button', { name: 'Se déconnecter' }));
  expect(await screen.findByText('Tu es déconnecté.')).toBeTruthy();
  expect(request).toHaveBeenCalledWith(
    '/api/auth/logout',
    expect.objectContaining({ method: 'POST' }),
  );
});

it('signale une facture absente sans quitter la page des ventes', async () => {
  serve('front_desk', () =>
    Response.json(
      { error: { code: 'invoice_not_found', message: 'Aucune facture pour cette vente.' } },
      { status: 404 },
    ),
  );
  signIn();

  const nav = await screen.findByRole('navigation', { name: 'Navigation principale' });
  expect(
    within(nav)
      .getAllByRole('link')
      .map((link) => link.textContent),
  ).toEqual(['Ventes', 'Cartes de fidélité']);
  const list = await screen.findByRole('region', { name: 'Ventes de toutes les caisses' });
  fireEvent.click(await within(list).findByRole('button', { name: 'Facture PDF' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Aucune facture pour cette vente.');
});

it('ouvre directement le stock au gestionnaire des stocks', async () => {
  globalThis.history.replaceState(null, '', '/comptes');
  const request = serve('stock_keeper');
  signIn();

  expect(await screen.findByRole('heading', { name: 'Stock' })).toBeTruthy();
  expect(globalThis.location.pathname).toBe('/stock');
  expect(screen.getByText(/Gestionnaire des stocks · compte/u)).toBeTruthy();
  expect(request.mock.calls.map(([path]) => path)).not.toContain('/api/checkouts');
});

it('donne au caissier la seule caisse, sans navigation ni déconnexion directe', async () => {
  serve('cashier');
  signIn();

  expect(await screen.findByText(/Caisse ouverte · compte/u)).toBeTruthy();
  expect(screen.queryByRole('navigation')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Se déconnecter' })).toBeNull();
});
