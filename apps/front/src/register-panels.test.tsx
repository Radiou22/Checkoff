import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import type { Delivery, SaleSummary } from '@checkoff/contracts';

import {
  DocumentsPanel,
  HistoryPanel,
  LoyaltyPanel,
  Messages,
  PaymentPanel,
  PendingNotice,
} from './register-panels.js';

afterEach(cleanup);

const delivery: Delivery = {
  attempts: 1,
  id: '4f211367-807d-4f47-8b1d-40c174af441e',
  lastError: null,
  sentAt: null,
  status: 'pending',
  workerInstance: null,
};

it('affiche l’erreur et le message de la caisse', () => {
  render(<Messages error="Article inconnu." notice="Vente encaissée." />);

  expect(screen.getByRole('alert').textContent).toBe('Article inconnu.');
  expect(screen.getByText('Vente encaissée.')).toBeTruthy();
});

it('rappelle l’encaissement interrompu à reprendre', () => {
  render(<PendingNotice pending={{ method: 'card', tenderedCents: 480 }} />);

  expect(screen.getByText(/4,80/u)).toBeTruthy();
});

it('transmet le mode de paiement choisi, la validation et le retour', () => {
  const onMethod = vi.fn();
  const onPay = vi.fn();
  const onBack = vi.fn();
  render(
    <PaymentPanel busy={false} method="cash" onBack={onBack} onMethod={onMethod} onPay={onPay} />,
  );

  expect(screen.getByRole('button', { name: 'Espèces' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'Carte (simulation)' }));
  fireEvent.click(screen.getByRole('button', { name: 'Espèces' }));
  fireEvent.click(screen.getByRole('button', { name: 'Valider le paiement' }));
  fireEvent.click(screen.getByRole('button', { name: 'Retour' }));

  expect(onMethod.mock.calls).toEqual([['card'], ['cash']]);
  expect(onPay).toHaveBeenCalledOnce();
  expect(onBack).toHaveBeenCalledOnce();
});

it('associe une carte saisie et détache la carte de la vente', () => {
  const onAttach = vi.fn();
  const onDetach = vi.fn();
  render(
    <LoyaltyPanel busy={false} loyaltyCode="CARTE-1" onAttach={onAttach} onDetach={onDetach} />,
  );

  expect(screen.getByText('Carte associée : CARTE-1')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Code de carte'), { target: { value: 'CARTE-2' } });
  fireEvent.change(screen.getByLabelText('E-mail (nouvelle carte)'), {
    target: { value: ' client@example.com ' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Associer la carte' }));
  fireEvent.click(screen.getByRole('button', { name: 'Détacher' }));

  expect(onAttach).toHaveBeenCalledWith('CARTE-2', 'client@example.com');
  expect(onDetach).toHaveBeenCalledOnce();
});

it('liste les ventes récentes et ouvre celle choisie', () => {
  const onChoose = vi.fn();
  const sale = {
    createdAt: '2026-11-20T10:00:00.000Z',
    id: '6e17c002-fd9d-4271-8204-a19aad5813bc',
    status: 'paid',
    totals: { totalCents: 480 },
  } as SaleSummary;
  const { rerender } = render(<HistoryPanel busy={false} onChoose={onChoose} sales={[sale]} />);

  fireEvent.click(screen.getByRole('button', { name: /Encaissée · 4,80/u }));
  expect(onChoose).toHaveBeenCalledWith(sale.id);

  rerender(<HistoryPanel busy={false} onChoose={onChoose} sales={[]} />);
  expect(screen.getByText('Aucune vente enregistrée.')).toBeTruthy();
});

it('propose les justificatifs et suit l’envoi en attente', () => {
  const onDownload = vi.fn();
  const onEmail = vi.fn();
  const onToggleInvoice = vi.fn();
  render(
    <DocumentsPanel
      busy={false}
      deliveries={{ invoice: { ...delivery, status: 'sent' }, ticket: delivery }}
      hasCard
      invoiceOpen
      onDownload={onDownload}
      onEmail={onEmail}
      onToggleInvoice={onToggleInvoice}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Télécharger le ticket' }));
  fireEvent.click(screen.getByRole('button', { name: 'Télécharger la facture' }));
  fireEvent.click(screen.getByRole('button', { name: 'Facture' }));
  fireEvent.click(screen.getByRole('button', { name: 'Vérifier l’envoi du ticket' }));

  expect(onDownload.mock.calls).toEqual([['ticket'], ['invoice']]);
  expect(onToggleInvoice).toHaveBeenCalledOnce();
  expect(onEmail).toHaveBeenCalledWith('ticket');
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: 'Envoyer la facture' }).disabled,
  ).toBe(true);
});
