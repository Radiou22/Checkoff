import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

/** Caractères tapés un à un par la douchette. */
function characters(text: string): string[] {
  return [...new Intl.Segmenter().segment(text)].map(({ segment }) => segment);
}

/** Lien GS1 lu sur un QR code par une douchette 2D, tapé très vite puis validé par Entrée. */
function scanGs1Link(start: number): void {
  for (const [index, key] of [
    ...characters('https://id.gs1.org/01/03760123456789'),
    'Enter',
  ].entries()) {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key });
    Object.defineProperty(event, 'timeStamp', { value: start + index * 5 });
    document.body.dispatchEvent(event);
  }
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
  // Réponse de la demande d'envoi de la facture, retenue jusqu'à l'annonce du job runner.
  let answerInvoice: (() => void) | undefined;
  const invoiceAnswered = new Promise<void>((resolve) => {
    answerInvoice = resolve;
  });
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
      expect(input).toEqual({
        billingAddress: '',
        email: 'client@example.test',
        firstName: 'Camille',
        lastName: 'Martin',
      });
      return Response.json({ code: '98012345678901234567' }, { status: 201 });
    }
    if (path === checkout + '/loyalty-card') {
      if (input.code === null) {
        current = { ...current, loyaltyCode: null, loyaltyCustomer: null };
        return Response.json(current);
      }

      expect(input).toEqual({ code: '98012345678901234567' });
      if (current.loyaltyCode) {
        return Response.json(
          {
            error: { code: 'loyalty_card_already_linked', message: 'Une carte est déjà associée.' },
          },
          { status: 409 },
        );
      }

      current = {
        ...current,
        loyaltyCode: '98012345678901234567',
        loyaltyCustomer: {
          billingAddress: '12 rue des Lilas, 75011 Paris',
          email: 'client@example.test',
          firstName: 'Camille',
          lastName: 'Martin',
        },
      };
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
    if (path === checkout + '/documents/invoice/email' && method === 'POST') {
      expect(input).toEqual({ recipientEmail: 'client@example.test' });
      await invoiceAnswered;
      return Response.json({ ...pending, id: invoiceDeliveryId }, { status: 202 });
    }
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
      expect(input).toEqual({ address: '12 rue des Lilas, 75011 Paris', name: 'Client Test' });
      current = { ...current, invoiceIssued: true };
      return Response.json({
        address: '12 rue des Lilas, 75011 Paris',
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
  fireEvent.click(screen.getByRole('button', { name: 'Créer une carte' }));
  fireEvent.change(screen.getByLabelText('Prénom'), { target: { value: 'Camille' } });
  fireEvent.change(screen.getByLabelText('Nom'), { target: { value: 'Martin' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));
  fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'client@example.test' } });
  fireEvent.click(screen.getByRole('button', { name: 'Créer la carte' }));
  expect(await screen.findByRole('button', { name: 'Télécharger la carte' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Terminer' }));
  expect(screen.queryByRole('dialog')).toBeNull();

  function scanCard() {
    fireEvent.change(scanner, { target: { value: '98012345678901234567' } });
    const form = scanner.closest('form');
    if (!form) throw new Error('Formulaire de scan introuvable.');
    fireEvent.submit(form);
  }

  scanCard();
  expect(await screen.findByText('Camille Martin')).toBeTruthy();
  scanCard();
  expect((await screen.findByRole('alert')).textContent).toBe('Une carte est déjà associée.');
  fireEvent.click(screen.getByRole('button', { name: 'Dissocier le client de la vente' }));
  await waitFor(() => {
    expect(screen.queryByText('Camille Martin')).toBeNull();
  });
  scanCard();
  expect(await screen.findByText('Camille Martin')).toBeTruthy();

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

  // Le ticket est proposé dès la vente encaissée.
  const ticket = screen.getByRole('dialog', { name: 'Ticket de caisse' });
  expect(within(ticket).getByText(/Monnaie à rendre/u)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Envoyer le ticket par e-mail/u }));
  fireEvent.click(await screen.findByRole('button', { name: 'Vérifier l’envoi du ticket' }));
  expect((await screen.findByRole('status')).textContent).toBe('Justificatif envoyé.');
  fireEvent.click(screen.getByRole('button', { name: 'Terminer' }));

  fireEvent.click(screen.getByRole('button', { name: 'Préparer la facture' }));
  expect(screen.queryByRole('button', { name: 'Envoyer la facture' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Télécharger la facture' })).toBeNull();
  const billingName = screen.getByLabelText<HTMLInputElement>('Nom du client');
  expect(billingName.value).toBe('Camille Martin');
  fireEvent.change(billingName, { target: { value: 'Client Test' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));
  expect(screen.getByLabelText<HTMLInputElement>('Adresse postale de facturation').value).toBe(
    '12 rue des Lilas, 75011 Paris',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Émettre la facture' }));
  expect((await screen.findByRole('status')).textContent).toBe('Facture émise.');
  expect(calls).toContain('PUT ' + checkout + '/invoice');
  expect(screen.getByText('Adresse d’envoi : client@example.test')).toBeTruthy();
  expect(calls).not.toContain('POST ' + checkout + '/documents/invoice/email');

  // L'envoi de la facture est confirmé par le flux temps réel, sans nouvelle vérification.
  // Le job runner annonce l'envoi avant que la caisse ait reçu la réponse de sa demande : l'annonce
  // ne doit pas être perdue ni remplacée par « en attente ».
  fireEvent.click(screen.getByRole('button', { name: 'Envoyer la facture' }));
  await waitFor(() => {
    expect(calls).toContain('POST ' + checkout + '/documents/invoice/email');
  });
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
    expect(screen.getByRole('status').textContent).toBe('Justificatif envoyé.');
  });
  answerInvoice?.();
  await waitFor(() => {
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Envoyer la facture' }).disabled,
    ).toBe(true);
  });
  expect(screen.queryByRole('button', { name: 'Vérifier l’envoi de la facture' })).toBeNull();
  expect(screen.getByRole('status').textContent).toBe('Justificatif envoyé.');
  expect(calls).not.toContain('GET ' + checkout + '/documents/invoice/email');
  fireEvent.click(screen.getByRole('button', { name: 'Terminer' }));

  fireEvent.click(screen.getByRole('button', { name: 'Ventes récentes' }));
  fireEvent.click(await screen.findByRole('button', { name: /Encaissée/u }));
  await waitFor(() => {
    expect(screen.queryByRole('region', { name: 'Ventes récentes' })).toBeNull();
  });
  expect(screen.queryByRole('button', { name: 'Préparer la facture' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Voir la facture' }));
  expect(screen.getByRole('button', { name: 'Télécharger la facture' })).toBeTruthy();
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
    if (path === '/api/printers') {
      return Response.json([{ id: printerId, lastSeenAt: null, name: 'Caisse 1', online: true }]);
    }
    if (path === checkout + '/print' && method === 'POST') {
      printRequests.push(JSON.parse(typeof init?.body === 'string' ? init.body : ''));
      return Response.json(
        {
          createdAt: new Date().toISOString(),
          error: null,
          finishedAt: null,
          id: '00000000-0000-4000-8000-0000000000f1',
          kind: 'ticket',
          printerId,
          saleId,
          state: 'pending',
        },
        { status: 201 },
      );
    }
    throw new Error('Unexpected request: ' + method + ' ' + path);
  });
  const printerId = '00000000-0000-4000-8000-0000000000e1';
  const printRequests: unknown[] = [];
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

  // Loi AGEC : le ticket est proposé, rien ne part à l'imprimante sans la demande du client.
  expect(printRequests).toEqual([]);
  // Seule imprimante du magasin : c'est celle du poste, sans choix à faire.
  fireEvent.click(await screen.findByRole('button', { name: 'Remettre le ticket' }));
  expect(screen.queryByLabelText('Imprimante de ce poste')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /^Imprimer le ticket/u }));
  await waitFor(() => {
    expect(screen.getByRole('status').textContent).toBe('Ticket envoyé à l’imprimante Caisse 1.');
  });
  expect(printRequests).toEqual([{ printerId }]);
  expect(screen.getByRole('heading', { name: 'Impression en cours' })).toBeDefined();
  // Le ticket PDF reste le dernier recours.
  expect(screen.getByRole('button', { name: 'Télécharger le PDF' })).toBeDefined();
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
  expect(screen.getByText('Ajouté : ' + product.name).closest('[aria-live=polite]')).toBeTruthy();

  readBarcode.mockReturnValue(null);
  await act(() => vi.advanceTimersByTimeAsync(1000));
  readBarcode.mockReturnValue(cameraCode);
  await act(() => vi.advanceTimersByTimeAsync(180));
  expect(request.mock.calls.filter(([path]) => path === lineUrl)).toHaveLength(2);

  fireEvent.click(screen.getByRole('button', { name: /Encaisser 4,80/u }));
  expect(track.stop).toHaveBeenCalledOnce();
  expect(screen.queryByRole('switch', { name: 'Caméra' })).toBeNull();
});

it('affiche dans une alerte le refus d’un code lu par la caméra', async () => {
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

  readBarcode.mockReturnValue(item.gencod);
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: vi.fn(async () => ({ getTracks: () => [], getVideoTracks: () => [] })),
    },
  });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  render(<App />);
  signIn();

  const camera = await screen.findByRole('switch', { name: 'Caméra' });
  vi.useFakeTimers({ toFake: ['clearInterval', 'performance', 'setInterval'] });
  camera.focus();
  fireEvent.click(camera);
  await screen.findByText(/Place un seul code-barres/u);
  await act(() => vi.advanceTimersByTimeAsync(180));

  const alert = screen.getByRole('alertdialog', { name: 'Code refusé' });
  expect(alert.textContent).toContain('Ce GENCOD est absent de la base articles.');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(document.documentElement.classList.contains('dialog-open')).toBe(true);

  fireEvent.click(screen.getByRole('button', { name: 'Reprendre le scan' }));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(document.documentElement.classList.contains('dialog-open')).toBe(false);
  expect(document.activeElement).toBe(camera);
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

it('ajoute un article lu à la douchette même quand le champ de saisie n’a pas le focus', async () => {
  const scanned: unknown[] = [];
  const request = vi.fn(async (path: string, init?: RequestInit): Promise<Response> => {
    if (path === '/api/auth/login') return Response.json(session(), { status: 201 });
    if (path === '/api/articles' || (path === '/api/checkouts' && init?.method === 'GET')) {
      return Response.json({ items: [], nextAfter: null });
    }
    // L'appairage reste en cours : seule compte la fenêtre ouverte par-dessus la caisse.
    if (path === '/api/displays')
      return new Promise<Response>(() => {
        // Jamais résolue : la fenêtre attend son QR code.
      });
    if (path === '/api/articles/scan') {
      scanned.push(JSON.parse(init?.body as string));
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
  await screen.findByLabelText('Saisie du code-barres');

  scanGs1Link(1000);

  expect((await screen.findByRole('alert')).textContent).toBe(
    'Ce GENCOD est absent de la base articles.',
  );
  expect(scanned).toEqual([{ gencod: item.gencod }]);

  // Pendant l'appairage de l'afficheur client, un scan n'ajoute rien à la vente cachée derrière.
  fireEvent.click(screen.getByRole('button', { name: 'Afficheur client' }));
  await screen.findByRole('dialog');
  scanGs1Link(5000);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(scanned).toHaveLength(1);
});

it('permet à un administrateur de gérer les cartes depuis la liste', async () => {
  const card = {
    billingAddress: null,
    code: '98012345678901234567',
    email: 'client@example.test',
    firstName: 'Camille',
    lastName: 'Martin',
  };
  const newCard = {
    billingAddress: '8 avenue Foch, 33000 Bordeaux',
    code: '98012345678901234568',
    email: 'alex@example.test',
    firstName: 'Alex',
    lastName: 'Dubois',
  };
  const path = '/api/loyalty-cards';
  const fetchRequest = vi.fn(async (url: string, init?: RequestInit): Promise<Response> => {
    if (url === '/api/auth/login') return Response.json(session(), { status: 201 });
    if (url === '/api/articles' || url === '/api/checkouts')
      return Response.json({ items: [], nextAfter: null });
    if (url === path && init?.method === 'POST') {
      if (typeof init.body !== 'string') throw new Error('Données de carte absentes.');
      const { code, ...identity } = newCard;
      expect(JSON.parse(init.body)).toEqual(identity);
      return Response.json({ code }, { status: 201 });
    }
    if (url === path) return Response.json({ items: [card], nextAfter: null });
    if (url === path + '/' + card.code && init?.method === 'PATCH') {
      if (typeof init.body !== 'string') throw new Error('Données de carte absentes.');
      expect(JSON.parse(init.body)).toEqual({
        billingAddress: '',
        email: card.email,
        firstName: 'Lou',
        lastName: card.lastName,
      });
      return Response.json({ ...card, firstName: 'Lou' });
    }
    if (url === path + '/' + card.code + '/document')
      return new Response('%PDF-test', { headers: { 'content-type': 'application/pdf' } });
    if (url === path + '/' + card.code && init?.method === 'DELETE')
      return new Response(null, { status: 204 });
    throw new Error('Unexpected request: ' + url);
  });
  vi.stubGlobal('fetch', fetchRequest);
  render(<App />);
  signIn();

  fireEvent.click(await screen.findByRole('link', { name: 'Cartes de fidélité' }));
  const search = screen.getByRole('searchbox', { name: 'Rechercher une carte' });
  fireEvent.change(search, { target: { value: 'absent' } });
  expect(await screen.findByText('Aucune carte trouvée.')).toBeTruthy();
  fireEvent.change(search, { target: { value: card.email } });
  fireEvent.click(screen.getByRole('button', { name: /Camille Martin/u }));

  fireEvent.change(screen.getByLabelText('Prénom'), { target: { value: 'Lou' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
  expect(await screen.findByRole('button', { name: /Lou Martin/u })).toBeTruthy();

  const clickDownload = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    expect(this.download).toBe(`carte-fidelite-${card.code}.pdf`);
  });
  vi.stubGlobal(
    'URL',
    Object.assign(class extends URL {}, {
      createObjectURL: vi.fn(() => 'blob:carte'),
      revokeObjectURL: vi.fn(),
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Télécharger la carte' }));
  await waitFor(() => {
    expect(clickDownload).toHaveBeenCalledOnce();
  });

  fireEvent.click(screen.getByRole('button', { name: 'Supprimer la carte' }));
  expect(screen.getByRole('button', { name: /Lou Martin/u })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Confirmer la suppression' }));
  expect(await screen.findByText('Aucune carte trouvée.')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Ajouter une carte' }));
  fireEvent.change(screen.getByLabelText('Prénom'), { target: { value: newCard.firstName } });
  fireEvent.change(screen.getByLabelText('Nom'), { target: { value: newCard.lastName } });
  fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));
  fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'ALEX@example.test' } });
  fireEvent.change(screen.getByLabelText('Adresse de facturation (facultative)'), {
    target: { value: newCard.billingAddress },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Créer la carte' }));
  expect(await screen.findByRole('button', { name: /Alex Dubois/u })).toBeTruthy();
  expect(screen.getByText('Code ' + newCard.code)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Terminer' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('heading', { name: 'Modifier la carte' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Télécharger la carte' })).toBeTruthy();
});

it('redirige un caissier qui ouvre la page de gestion des cartes', async () => {
  globalThis.history.replaceState(null, '', '/fidelite');
  const adminSession = session();
  const fetchRequest = vi.fn(async (url: string): Promise<Response> => {
    if (url === '/api/auth/login') {
      return Response.json({
        ...adminSession,
        user: { ...adminSession.user, role: 'cashier' },
      });
    }
    if (url === '/api/articles' || url === '/api/checkouts')
      return Response.json({ items: [], nextAfter: null });
    throw new Error('Unexpected request: ' + url);
  });
  vi.stubGlobal('fetch', fetchRequest);
  render(<App />);
  signIn();

  expect(await screen.findByRole('button', { name: 'Fidélité' })).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Cartes de fidélité' })).toBeNull();
  expect(globalThis.location.pathname).toBe('/');
  expect(fetchRequest.mock.calls.map(([url]) => url)).not.toContain('/api/loyalty-cards');
});

it('marque les articles en rupture dans le catalogue et suit le stock en direct', async () => {
  const other: PricedArticle = { ...item, gencod: '3017620422003', name: 'Pâte à tartiner' };
  const stockOf = (article: PricedArticle, available: number) => ({
    available,
    gencod: article.gencod,
    onHand: available,
    reserved: 0,
  });
  const live = new TransformStream<Uint8Array>();
  const writer = live.writable.getWriter();
  const request = vi.fn(async (path: string, init?: RequestInit): Promise<Response> => {
    if (path === '/api/auth/login') return Response.json(session(), { status: 201 });
    if (path === '/api/articles') return Response.json({ items: [item, other], nextAfter: null });
    if (path === '/api/checkouts' && init?.method === 'GET')
      return Response.json({ items: [], nextAfter: null });
    if (path === '/api/stock')
      return Response.json({ items: [stockOf(item, 1), stockOf(other, 0)], nextAfter: null });
    if (path === '/api/events')
      return new Response(live.readable, { headers: { 'content-type': 'text/event-stream' } });
    if (path === '/api/articles/scan') return Response.json(other);
    throw new Error('Unexpected request: ' + path);
  });
  vi.stubGlobal('fetch', request);
  render(<App />);
  signIn();

  const choice = (name: RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
  await waitFor(() => {
    expect(choice(/Pâte à tartiner/u).textContent).toContain('Rupture de stock');
  });
  expect(choice(/Pâte à tartiner/u).disabled).toBe(true);
  expect(choice(/Pommes Pink Lady/u).textContent).not.toContain('Rupture de stock');

  // Scanné, l'article en rupture est refusé avant même d'ouvrir une vente.
  fireEvent.change(screen.getByLabelText('Saisie du code-barres'), {
    target: { value: other.gencod },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Entrée' }));
  expect((await screen.findByRole('alert')).textContent).toBe(
    'Cet article est en rupture de stock.',
  );
  expect(
    request.mock.calls.some(([path, init]) => path === '/api/checkouts' && init?.method === 'POST'),
  ).toBe(false);

  // Une correction rend l'article disponible, une vente épuise l'autre : le catalogue suit en direct.
  void writer.write(sse({ stock: stockOf(other, 4), type: 'stock' }));
  void writer.write(sse({ stock: stockOf(item, 0), type: 'stock' }));
  await waitFor(() => {
    expect(choice(/Pommes Pink Lady/u).textContent).toContain('Rupture de stock');
  });
  expect(choice(/Pâte à tartiner/u).textContent).not.toContain('Rupture de stock');
  expect(choice(/Pâte à tartiner/u).disabled).toBe(false);
});

it('pèse un article vendu au poids en deux appuis sur Entrée et l’ajoute au panier', async () => {
  const apples: PricedArticle = {
    brand: 'Vrac',
    category: 'Fruits',
    gencod: '2000000000015',
    name: 'Pommes Gala',
    soldByWeight: true,
    unitPriceCents: 399,
    vatRateBps: 550,
  };
  // Balance simulée : le test y écrit ce que le trackpad mesurerait.
  const scale = new TransformStream<Uint8Array>();
  const weigh = scale.writable.getWriter();
  let current = emptySale();
  const request = vi.fn(async (path: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method || 'GET';
    if (path === '/api/auth/login') return Response.json(session(), { status: 201 });
    if (path === '/api/articles') return Response.json({ items: [apples], nextAfter: null });
    if (path === '/api/checkouts' && method === 'GET')
      return Response.json({ items: [], nextAfter: null });
    if (path === '/api/checkouts' && method === 'POST') return Response.json(current);
    if (path === '/api/stock')
      return Response.json({
        items: [{ available: 5000, gencod: apples.gencod, onHand: 5000, reserved: 0 }],
        nextAfter: null,
      });
    if (path === 'http://127.0.0.1:5899/scale/events') {
      // Balance lue sur le Mac de la caisse : le jeton de session n'y part jamais.
      expect(new Headers(init?.headers).get('authorization')).toBeNull();
      return new Response(scale.readable, { headers: { 'content-type': 'text/event-stream' } });
    }
    if (path === `/api/checkouts/${saleId}/lines/${apples.gencod}`) {
      const quantity =
        method === 'PUT' && typeof init?.body === 'string'
          ? (JSON.parse(init.body) as { quantity: number }).quantity
          : 0;
      current = { ...current, ...calculate(quantity ? [{ ...apples, quantity }] : []) };
      return Response.json(current);
    }
    if (path === '/api/events') return new Response(new ReadableStream());
    throw new Error('Unexpected request: ' + method + ' ' + path);
  });
  vi.stubGlobal('fetch', request);
  vi.spyOn(globalThis.navigator, 'userAgent', 'get').mockReturnValue(
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
  );
  render(<App />);
  signIn();

  fireEvent.click(await screen.findByRole('button', { name: /Pommes Gala.*3,99.*kg/u }));
  expect(await screen.findByRole('region', { name: 'Pesée' })).toBeTruthy();
  expect(screen.queryByRole('group', { name: 'Pavé numérique' })).toBeNull();

  void weigh.write(sse({ grams: 38, stable: true, touching: true }));
  await screen.findByText(/1\. Pose un doigt/u);
  // La touche Entrée est écoutée dans un effet, branché juste après l'affichage : sur une machine
  // lente, un appui trop rapide serait perdu. Peser le doigt une deuxième fois ne change rien.
  await waitFor(() => {
    fireEvent.keyDown(globalThis.window, { key: 'Enter' });
    expect(screen.getByText(/2\. Garde le doigt posé/u)).toBeTruthy();
  });
  void weigh.write(sse({ grams: 780, stable: true, touching: true }));
  await screen.findByText('0,742 kg');
  fireEvent.keyDown(globalThis.window, { key: 'Enter' });

  expect((await screen.findByRole('status')).textContent).toBe(
    'Pommes Gala : 0,742 kg ajouté au panier.',
  );
  expect(request).toHaveBeenCalledWith(
    `/api/checkouts/${saleId}/lines/${apples.gencod}`,
    expect.objectContaining({ body: JSON.stringify({ quantity: 742 }), method: 'PUT' }),
  );
  const basket = screen.getByRole('region', { name: 'Panier' });
  // Intl sépare le montant du symbole par une espace insécable.
  expect(basket.textContent).toMatch(/0,742 kg × 3,99\s€ \/ kg/u);
  expect(basket.textContent).toContain('1 article');
  expect(screen.queryByRole('region', { name: 'Pesée' })).toBeNull();

  // Une deuxième pesée dépasserait le stock : refusée sans appel à l'API.
  fireEvent.click(screen.getByRole('button', { name: /Pommes Gala.*3,99.*kg/u }));
  fireEvent.change(await screen.findByLabelText(/Poids saisi/u), { target: { value: '4,5' } });
  fireEvent.click(screen.getByRole('button', { name: 'Ajouter ce poids' }));
  expect((await screen.findByRole('alert')).textContent).toBe(
    'Stock insuffisant : il n’en reste que 5,000 kg.',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Annuler la pesée' }));
  expect(screen.getByRole('group', { name: 'Pavé numérique' })).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Retirer la pesée de Pommes Gala' }));
  await waitFor(() => {
    expect(basket.textContent).toContain('Le panier est vide.');
  });
});
