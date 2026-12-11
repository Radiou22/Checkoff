import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import type { SaleSummary } from '@checkoff/contracts';

import {
  DocumentsPanel,
  HistoryPanel,
  LoyaltyPanel,
  Messages,
  PaymentPanel,
  PendingNotice,
} from './register-panels.js';

afterEach(cleanup);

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

it('associe une carte existante ou ouvre la création d’une carte', () => {
  const onAttach = vi.fn();
  const onCreate = vi.fn();
  render(<LoyaltyPanel action={null} busy={false} onAttach={onAttach} onCreate={onCreate} />);

  fireEvent.change(screen.getByLabelText('Code d’une carte existante'), {
    target: { value: 'CARTE-1' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Associer la carte' }));
  fireEvent.click(screen.getByRole('button', { name: 'Créer une carte' }));

  expect(onAttach).toHaveBeenCalledWith('CARTE-1');
  expect(onCreate).toHaveBeenCalledOnce();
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

it('ouvre la remise du ticket et la préparation de la facture', () => {
  const onOpen = vi.fn();
  const props = {
    busy: false,
    onChoosePrinter: vi.fn(),
    onOpen,
    onPrint: vi.fn(),
    printers: [],
    printJob: null,
    stationPrinter: '',
  };
  const { rerender } = render(<DocumentsPanel {...props} invoiceIssued={false} />);

  fireEvent.click(screen.getByRole('button', { name: 'Remettre le ticket' }));
  fireEvent.click(screen.getByRole('button', { name: 'Préparer la facture' }));
  expect(onOpen.mock.calls).toEqual([['ticket'], ['invoice']]);

  rerender(<DocumentsPanel {...props} invoiceIssued />);
  expect(screen.getByRole('button', { name: 'Voir la facture' })).toBeTruthy();
});
