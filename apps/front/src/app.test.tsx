import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import type { Delivery, PaymentInput, PricedArticle, Sale } from '@checkoff/contracts';
import { calculate } from '@checkoff/contracts';

import { App } from './app.js';

const readBarcode = vi.hoisted(() => vi.fn<() => null | string>());
vi.mock('./barcode-reader.js', () => ({ createBarcodeReader: () => readBarcode }));

const userId = 'de305d54-75b4-431b-adb2-eb6b9e546014';
const saleId = '6e17c002-fd9d-4271-8204-a19aad5813bc';
const deliveryId = '4f211367-807d-4f47-8b1d-40c174af441e';
const invoiceDeliveryId = '9b2b1c55-3d8e-4f4c-9a51-0c6a0f3e2d11';
const date = '2026-11-20T10:00:00.000Z';
const item: PricedArticle = {
  brand: 'Verger',
  category: 'Fruits',
  gencod: '3760123456789',
  name: 'Pommes Pink Lady',
  unitPriceCents: 240,
  vatRateBps: 550,
};

function session() {
  return {
    expiresAt: date,
    token: 'checkout-jwt',
    user: { id: userId, role: 'admin', username: 'admin' },
  };
}

function emptySale(): Sale {
  return {
    cashierId: userId,
    createdAt: date,
    id: saleId,
    loyaltyCode: null,
    paidAt: null,
    payment: null,
    pendingPayment: null,
    status: 'open',
    ...calculate([]),
  };
}

/** Message SSE tel que l'API l'écrit sur le flux. */
function sse(event: unknown): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
}

function signIn() {
  fireEvent.change(screen.getByLabelText('Identifiant'), { target: { value: 'admin' } });
  fireEvent.change(screen.getByLabelText('Mot de passe'), { target: { value: 'test-password' } });
  fireEvent.click(screen.getByRole('button', { name: 'Se connecter' }));
}

afterEach(() => {
  cleanup();
  globalThis.history.replaceState(null, '', '/');
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('encaisse un article scanné et suit la file du ticket après une erreur de paiement', async () => {
  let current = emptySale();
  const pending: Delivery = {
    attempts: 0,
    id: deliveryId,
    lastError: null,
    sentAt: null,
    status: 'pending',
    workerInstance: null,
  };
  const checkout = '/api/checkouts/' + saleId;
  const calls: string[] = [];
  // Flux temps réel : le test y écrit ce que le job runner annoncerait.
  const live = new TransformStream<Uint8Array>();
  const writer = live.writable.getWriter();
  void writer.write(new TextEncoder().encode('retry: 3000\n\n: ping\n\n'));
  const request = vi.fn(async (path: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method || 'GET';
    calls.push(method + ' ' + path);
    if (path === '/api/auth/login') return Response.json(session(), { status: 201 });
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer checkout-jwt');
    const input =
      typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    if (path === '/api/articles') return Response.json({ items: [item], nextAfter: null });
    if (path === '/api/events')
      return new Response(live.readable, { headers: { 'content-type': 'text/event-stream' } });
    if (path === '/api/articles/scan') {
      expect(method).toBe('POST');
      expect(input).toEqual({ gencod: item.gencod });
      return Response.json(item);
    }
    if (path === '/api/checkouts' && method === 'GET')
      return Response.json({ items: current.status === 'paid' ? [current] : [], nextAfter: null });
    if (path === '/api/checkouts' && method === 'POST')
      return Response.json(current, { status: 201 });
    if (path === checkout + '/lines/' + item.gencod) {
      expect(input).toEqual({ quantity: 1 });
      current = { ...current, ...calculate([{ ...item, quantity: 1 }]) };
      return Response.json(current);
    }
    if (path === '/api/loyalty-cards') {
      expect(input).toEqual({ code: 'DEMO-24', email: 'client@example.test' });
      return Response.json({ code: 'DEMO-24' }, { status: 201 });
    }
    if (path === checkout + '/loyalty-card') {
      expect(input).toEqual({ code: 'DEMO-24' });
      current = { ...current, loyaltyCode: 'DEMO-24' };
      return Response.json(current);
    }
    if (path === checkout && method === 'GET') return Response.json(current);
    if (path === checkout + '/finalize') {
      if (input.tenderedCents === 100) {
        return Response.json(
          { error: { code: 'payment_declined', message: 'Montant insuffisant.' } },
          { status: 422 },
        );
      }
      expect(input).toEqual({ method: 'cash', tenderedCents: 300 });
      current = {
        ...current,
        paidAt: date,
        payment: {
          amountCents: 240,
          changeCents: 60,
          method: 'cash',
          processedAt: date,
          reference: null,
          tenderedCents: 300,
        },
        status: 'paid',
      };
      return Response.json(current);
    }
    if (path === checkout + '/documents/invoice/email' && method === 'POST')
      return Response.json({ ...pending, id: invoiceDeliveryId }, { status: 202 });
    if (path === checkout + '/documents/ticket/email') {
      if (method === 'POST') return Response.json(pending, { status: 202 });
      return Response.json({
        ...pending,
        attempts: 1,
        sentAt: date,
        status: 'sent',
        workerInstance: 'worker-1',
      });
    }
    if (path === checkout + '/invoice') {
      expect(input).toEqual({ address: 'Paris', name: 'Client Test' });
      current = { ...current, invoiceIssued: true };
      return Response.json({
        address: 'Paris',
        issuedAt: date,
        name: 'Client Test',
        number: 1,
        saleId,
      });
    }
    throw new Error('Unexpected request: ' + path);
  });
  vi.stubGlobal('fetch', request);
  render(<App />);
  signIn();

  const scanner = await screen.findByLabelText('Saisie du code-barres');
  fireEvent.change(scanner, { target: { value: item.gencod } });
  fireEvent.click(screen.getByRole('button', { name: 'Entrée' }));
  await waitFor(() => {
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: /Encaisser 2,40/u }).disabled,
    ).toBe(false);
  });

  fireEvent.click(screen.getByRole('button', { name: 'Fidélité' }));
  fireEvent.change(screen.getByLabelText('Code de carte'), { target: { value: 'DEMO-24' } });
  fireEvent.change(screen.getByLabelText('E-mail (nouvelle carte)'), {
    target: { value: 'client@example.test' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Associer la carte' }));
  expect((await screen.findByRole('status')).textContent).toMatch(/associée/u);

  fireEvent.click(screen.getByRole('button', { name: /Encaisser 2,40/u }));
  const amount = screen.getByLabelText('Montant reçu en espèces (€)');
  fireEvent.change(amount, { target: { value: '1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Valider le paiement' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Montant insuffisant.');
  fireEvent.click(screen.getByRole('button', { name: 'Vider la saisie' }));
  fireEvent.click(screen.getByRole('button', { name: '3' }));
  fireEvent.click(screen.getByRole('button', { name: '.' }));
  fireEvent.click(screen.getByRole('button', { name: '00' }));
  fireEvent.click(screen.getByRole('button', { name: 'Entrée' }));
  expect((await screen.findByRole('status')).textContent).toMatch(/Monnaie à rendre.*0,60/u);

  fireEvent.click(screen.getByRole('button', { name: 'Envoyer le ticket' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Vérifier l’envoi du ticket' }));
  expect((await screen.findByRole('status')).textContent).toBe('Justificatif envoyé.');

  fireEvent.click(screen.getByRole('button', { name: 'Préparer la facture' }));
  expect(screen.queryByRole('button', { name: 'Envoyer la facture' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Télécharger la facture' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Nom du client'), { target: { value: 'Client Test' } });
  fireEvent.change(screen.getByLabelText('Adresse de facturation'), { target: { value: 'Paris' } });
  fireEvent.click(screen.getByRole('button', { name: 'Émettre la facture' }));
  expect((await screen.findByRole('status')).textContent).toBe('Facture émise.');
  expect(calls).toContain('PUT ' + checkout + '/invoice');
  expect(calls).not.toContain('POST ' + checkout + '/documents/invoice/email');

  // L'envoi de la facture est confirmé par le flux temps réel, sans nouvelle vérification.
  fireEvent.click(screen.getByRole('button', { name: 'Envoyer la facture' }));
  await screen.findByRole('button', { name: 'Vérifier l’envoi de la facture' });
  void writer.write(
    sse({
      delivery: {
        ...pending,
        attempts: 1,
        id: invoiceDeliveryId,
        sentAt: date,
        status: 'sent',
        workerInstance: 'worker-2',
      },
      documentType: 'invoice',
      saleId,
      type: 'delivery',
    }),
  );
  await waitFor(() => {
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Envoyer la facture' }).disabled,
    ).toBe(true);
  });
  expect(screen.getByRole('status').textContent).toBe('Justificatif envoyé.');
  expect(calls).not.toContain('GET ' + checkout + '/documents/invoice/email');

  fireEvent.click(screen.getByRole('button', { name: 'Ventes récentes' }));
  fireEvent.click(await screen.findByRole('button', { name: /Encaissée/u }));
  await waitFor(() => {
    expect(screen.queryByRole('region', { name: 'Ventes récentes' })).toBeNull();
  });
  expect(screen.getByRole('button', { name: 'Télécharger la facture' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Préparer la facture' })).toBeNull();
});

it('fige la vente après une coupure pendant l’encaissement et la reprend à l’identique', async () => {
  const lines = calculate([{ ...item, quantity: 2 }]);
  let current: Sale = { ...emptySale(), ...lines };
  const { lines: _lines, ...summary } = current;
  const checkout = '/api/checkouts/' + saleId;
  const payments: unknown[] = [];
  const request = vi.fn(async (path: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method || 'GET';
    if (path === '/api/auth/login') return Response.json(session(), { status: 201 });
    if (path === '/api/articles') return Response.json({ items: [item], nextAfter: null });
    if (path === '/api/checkouts') return Response.json({ items: [summary], nextAfter: null });
    if (path === checkout && method === 'GET') return Response.json(current);
    if (path === checkout + '/finalize') {
      const body = JSON.parse(init?.body as string) as PaymentInput;
      payments.push(body);
      if (payments.length === 1) {
        // Le débit est accepté, puis la réponse du stock se perd : la vente reste en suspens.
        current = { ...current, pendingPayment: body };
        return Response.json(
          { error: { code: 'service_unavailable', message: 'Service stock indisponible.' } },
          { status: 503 },
        );
      }
      current = {
        ...current,
        paidAt: date,
        payment: {
          ...body,
          amountCents: 480,
          changeCents: 0,
          processedAt: date,
          reference: 'PAY-0123456789AB',
        },
        pendingPayment: null,
        status: 'paid',
      };
      return Response.json(current);
    }
    throw new Error('Unexpected request: ' + method + ' ' + path);
  });
  vi.stubGlobal('fetch', request);
  render(<App />);
  signIn();

  fireEvent.click(await screen.findByRole('button', { name: /Encaisser 4,80/u }));
  fireEvent.click(screen.getByRole('button', { name: 'Carte (simulation)' }));
  fireEvent.click(screen.getByRole('button', { name: 'Valider le paiement' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Service stock indisponible.');

  const resume = await screen.findByRole('button', { name: 'Reprendre l’encaissement' });
  expect(screen.queryByRole('button', { name: /Encaisser/u })).toBeNull();
  expect(screen.getByText(/Encaissement par carte de 4,80.*interrompu/u)).toBeTruthy();
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: 'Ajouter un Pommes Pink Lady' }).disabled,
  ).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Fidélité' }).disabled).toBe(true);

  fireEvent.click(resume);
  expect((await screen.findByRole('status')).textContent).toBe('Vente encaissée.');
  expect(payments).toEqual([
    { method: 'card', tenderedCents: 480 },
    { method: 'card', tenderedCents: 480 },
  ]);
  expect(screen.queryByRole('button', { name: 'Reprendre l’encaissement' })).toBeNull();
});

it('reprend un panier ouvert et clôture la session', async () => {
  const current = { ...emptySale(), ...calculate([{ ...item, quantity: 2 }]) };
  const { lines: _lines, ...summary } = current;
  const request = vi.fn(async (path: string): Promise<Response> => {
    if (path === '/api/auth/login') return Response.json(session(), { status: 201 });
    if (path === '/api/articles') return Response.json({ items: [item], nextAfter: null });
    if (path === '/api/checkouts') return Response.json({ items: [summary], nextAfter: null });
    if (path === '/api/checkouts/' + saleId) return Response.json(current);
    if (path === '/api/registers/close')
      return Response.json(
        { closedAt: date, id: deliveryId, openedAt: date, status: 'queued' },
        { status: 202 },
      );
    throw new Error('Unexpected request: ' + path);
  });
  vi.stubGlobal('fetch', request);
  render(<App />);
  signIn();
  expect(await screen.findByRole('button', { name: /Encaisser 4,80/u })).toBeTruthy();
  fireEvent.click(screen.getByRole('link', { name: 'Base articles' }));
  expect(globalThis.location.pathname).toBe('/articles');
  expect(screen.getByRole('heading', { name: 'Base articles' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Encaisser/u })).toBeNull();

  fireEvent.click(screen.getByRole('link', { name: 'Caisse' }));
  expect(screen.getByRole('button', { name: /Encaisser 4,80/u })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Ajouter un article' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Ventes récentes' }));
  expect(await screen.findByRole('region', { name: 'Ventes récentes' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Clôturer la caisse' }));
  expect(await screen.findByRole('heading', { name: 'Connexion à la caisse' })).toBeTruthy();
  expect(screen.getByRole('status').textContent).toContain('Caisse clôturée');
  expect(request).toHaveBeenCalledWith('/api/registers/close', expect.anything());
});

it('ajoute le code caméra une seule fois tant qu’il reste visible et libère la caméra au paiement', async () => {
  const product = { ...item, gencod: '036000291452' };
  const cameraCode = '0' + product.gencod;
  const lineUrl = `/api/checkouts/${saleId}/lines/${product.gencod}`;
  const track = Object.assign(new EventTarget(), { stop: vi.fn() });
  const getUserMedia = vi.fn(async () => ({
    getTracks: () => [track],
    getVideoTracks: () => [track],
  }));

  const request = vi.fn(async (path: string, init?: RequestInit): Promise<Response> => {
    if (path === '/api/auth/login') return Response.json(session(), { status: 201 });
    if (path === '/api/articles') return Response.json({ items: [product], nextAfter: null });
    if (path === '/api/articles/scan') {
      expect(init?.method).toBe('POST');
      expect(init?.body).toBe(JSON.stringify({ gencod: cameraCode }));
      return Response.json(product);
    }
    if (path === '/api/checkouts') {
      return Response.json(init?.method === 'POST' ? emptySale() : { items: [], nextAfter: null });
    }
    if (path === lineUrl && typeof init?.body === 'string') {
      const { quantity } = JSON.parse(init.body) as { quantity: number };
      return Response.json({ ...emptySale(), ...calculate([{ ...product, quantity }]) });
    }
    throw new Error('Unexpected request: ' + path);
  });

  readBarcode.mockReturnValue(cameraCode);
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  render(<App />);
  signIn();

  const camera = await screen.findByRole('switch', { name: 'Caméra' });
  expect(getUserMedia).not.toHaveBeenCalled();

  vi.useFakeTimers({ toFake: ['clearInterval', 'performance', 'setInterval'] });
  fireEvent.click(camera);
  await screen.findByText(/Place un seul code-barres/u);

  await act(() => vi.advanceTimersByTimeAsync(1800));
  expect(request.mock.calls.filter(([path]) => path === lineUrl)).toHaveLength(1);

  readBarcode.mockReturnValue(null);
  await act(() => vi.advanceTimersByTimeAsync(1000));
  readBarcode.mockReturnValue(cameraCode);
  await act(() => vi.advanceTimersByTimeAsync(180));
  expect(request.mock.calls.filter(([path]) => path === lineUrl)).toHaveLength(2);

  fireEvent.click(screen.getByRole('button', { name: /Encaisser 4,80/u }));
  expect(track.stop).toHaveBeenCalledOnce();
  expect(screen.queryByRole('switch', { name: 'Caméra' })).toBeNull();
});

it('refuse un GENCOD absent sans créer de fiche ni de panier', async () => {
  const request = vi.fn(async (path: string, init?: RequestInit): Promise<Response> => {
    if (path === '/api/auth/login') return Response.json(session(), { status: 201 });
    if (path === '/api/articles' || (path === '/api/checkouts' && init?.method === 'GET')) {
      return Response.json({ items: [], nextAfter: null });
    }
    if (path === '/api/articles/scan') {
      return Response.json(
        {
          error: {
            code: 'article_not_found',
            message: 'Ce GENCOD est absent de la base articles.',
          },
        },
        { status: 404 },
      );
    }
    throw new Error('Unexpected request: ' + path);
  });
  vi.stubGlobal('fetch', request);
  render(<App />);
  signIn();

  const entry = await screen.findByLabelText('Saisie du code-barres');
  fireEvent.change(entry, { target: { value: item.gencod } });
  fireEvent.click(screen.getByRole('button', { name: 'Entrée' }));

  expect((await screen.findByRole('alert')).textContent).toBe(
    'Ce GENCOD est absent de la base articles.',
  );
  expect(screen.getByRole<HTMLButtonElement>('button', { name: /Encaisser/u }).disabled).toBe(true);
  expect(request.mock.calls.filter(([path]) => path === '/api/checkouts')).toHaveLength(1);
});
