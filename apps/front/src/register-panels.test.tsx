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

it('crée une carte à partir du nom et de l’e-mail, puis propose son téléchargement', () => {
  const onAttach = vi.fn();
  const onCreate = vi.fn();
  const onDownload = vi.fn();
  const { rerender } = render(
    <LoyaltyPanel
      action={null}
      busy={false}
      createdCode=""
      onAttach={onAttach}
      onCreate={onCreate}
      onDownload={onDownload}
    />,
  );

  fireEvent.change(screen.getByLabelText('Prénom'), { target: { value: 'Camille' } });
  fireEvent.change(screen.getByLabelText('Nom'), { target: { value: 'Martin' } });
  fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'client@example.com' } });
  fireEvent.click(screen.getByRole('button', { name: 'Créer la carte' }));
  expect(onCreate).toHaveBeenCalledWith({
    billingAddress: '',
    email: 'client@example.com',
    firstName: 'Camille',
    lastName: 'Martin',
  });

  rerender(
    <LoyaltyPanel
      action={null}
      busy={false}
      createdCode="98012345678901234567"
      onAttach={onAttach}
      onCreate={onCreate}
      onDownload={onDownload}
    />,
  );
  expect(screen.getByText('Code de la carte 98012345678901234567')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Télécharger la carte' }));
  expect(onDownload).toHaveBeenCalledOnce();
  fireEvent.change(screen.getByLabelText('Code d’une carte existante'), {
    target: { value: 'CARTE-1' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Associer la carte' }));
  expect(onAttach).toHaveBeenCalledWith('CARTE-1');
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
      invoiceIssued
      onChoosePrinter={vi.fn()}
      onDownload={onDownload}
      onEmail={onEmail}
      onPrint={vi.fn()}
      onToggleInvoice={onToggleInvoice}
      printers={[]}
      printJob={null}
      showBillingForm={false}
      stationPrinter=""
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Télécharger le ticket' }));
  fireEvent.click(screen.getByRole('button', { name: 'Télécharger la facture' }));
  fireEvent.click(screen.getByRole('button', { name: 'Vérifier l’envoi du ticket' }));

  expect(onDownload.mock.calls).toEqual([['ticket'], ['invoice']]);
  expect(screen.queryByRole('button', { name: 'Préparer la facture' })).toBeNull();
  expect(onEmail).toHaveBeenCalledWith('ticket');
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: 'Envoyer la facture' }).disabled,
  ).toBe(true);
});
