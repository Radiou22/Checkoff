import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import type { Delivery, Printer, PrintJob } from '@checkoff/contracts';

import { CardDialog } from './card-dialog.js';
import { InvoiceDialog, TicketDialog } from './document-dialogs.js';
import { StepDialog } from './step-dialog.js';

afterEach(cleanup);

const code = '98012345678901234567';

const delivery: Delivery = {
  attempts: 1,
  id: '4f211367-807d-4f47-8b1d-40c174af441e',
  lastError: null,
  sentAt: null,
  status: 'pending',
  workerInstance: null,
};

function currentStep(): null | string | undefined {
  return screen
    .getByRole('list', { name: /^Étape \d sur \d$/u })
    .querySelector('[aria-current="step"]')?.textContent;
}

it('indique l’étape courante et se ferme par la croix ou Échap, sauf pendant une action', () => {
  const onClose = vi.fn();
  const { rerender } = render(
    <StepDialog label="Essai" onClose={onClose} step={1} steps={['Un', 'Deux']} title="Titre">
      <input aria-label="Champ" />
    </StepDialog>,
  );

  expect(screen.getByRole('dialog', { name: 'Essai' })).toBeTruthy();
  expect(document.documentElement.classList.contains('dialog-open')).toBe(true);
  expect(currentStep()).toBe('Deux');
  expect(screen.getByRole('list', { name: 'Étape 2 sur 2' })).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByLabelText('Champ'));

  fireEvent.keyDown(screen.getByLabelText('Champ'), { key: 'Escape' });
  fireEvent.click(screen.getByRole('button', { name: 'Fermer' }));
  expect(onClose).toHaveBeenCalledTimes(2);

  rerender(
    <StepDialog busy label="Essai" onClose={onClose} step={1} steps={['Un', 'Deux']} title="Titre">
      <input aria-label="Champ" />
    </StepDialog>,
  );
  fireEvent.keyDown(screen.getByLabelText('Champ'), { key: 'Escape' });
  expect(onClose).toHaveBeenCalledTimes(2);

  cleanup();
  expect(document.documentElement.classList.contains('dialog-open')).toBe(false);
});

it('crée une carte en gardant la saisie d’une étape à l’autre', () => {
  const onCreate = vi.fn();
  const onAttach = vi.fn();
  const onDownload = vi.fn();
  const props = {
    busy: false,
    creating: false,
    downloading: false,
    onAttach,
    onClose: vi.fn(),
    onCreate,
    onDownload,
  };
  const { rerender } = render(<CardDialog {...props} code="" />);

  expect(currentStep()).toBe('Identité');
  fireEvent.change(screen.getByLabelText('Prénom'), { target: { value: 'Camille' } });
  fireEvent.change(screen.getByLabelText('Nom'), { target: { value: 'Martin' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));

  expect(currentStep()).toBe('Coordonnées');
  fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'client@example.com' } });
  fireEvent.click(screen.getByRole('button', { name: 'Retour' }));
  expect(screen.getByLabelText<HTMLInputElement>('Prénom').value).toBe('Camille');
  fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));
  expect(screen.getByLabelText<HTMLInputElement>('E-mail').value).toBe('client@example.com');
  fireEvent.click(screen.getByRole('button', { name: 'Créer la carte' }));

  expect(onCreate).toHaveBeenCalledWith({
    billingAddress: '',
    email: 'client@example.com',
    firstName: 'Camille',
    lastName: 'Martin',
  });

  rerender(<CardDialog {...props} code={code} />);
  expect(currentStep()).toBe('Carte');
  expect(screen.getByText('Code ' + code)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Télécharger la carte' }));
  fireEvent.click(screen.getByRole('button', { name: 'Associer à la vente' }));
  expect(onDownload).toHaveBeenCalledOnce();
  expect(onAttach).toHaveBeenCalledOnce();
});

it('imprime le ticket ou l’envoie, puis passe à l’étape suivante si l’action aboutit', async () => {
  const onDownload = vi.fn(() => Promise.resolve(true));
  const onEmail = vi.fn(() => Promise.resolve(false));
  const props = {
    busy: false,
    delivery: undefined,
    downloading: false,
    onClose: vi.fn(),
    onDownload,
    onEmail,
    sending: false,
    totalCents: 240,
  };
  const { rerender } = render(<TicketDialog {...props} email={undefined} />);

  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: /Envoyer le ticket par e-mail/u })
      .disabled,
  ).toBe(true);

  rerender(<TicketDialog {...props} email="client@example.com" />);
  fireEvent.click(screen.getByRole('button', { name: /Envoyer le ticket par e-mail/u }));
  await waitFor(() => {
    expect(onEmail).toHaveBeenCalledOnce();
  });
  expect(currentStep()).toBe('Remise');

  fireEvent.click(screen.getByRole('button', { name: /Imprimer le ticket/u }));
  expect(await screen.findByText('Ticket prêt à imprimer')).toBeTruthy();
  expect(currentStep()).toBe('Ticket');
});

it('imprime le ticket sur l’imprimante choisie pour ce poste, puis suit l’impression', async () => {
  const printers: Printer[] = [
    {
      id: '00000000-0000-4000-8000-0000000000e1',
      lastSeenAt: null,
      name: 'Caisse 1',
      online: true,
    },
    {
      id: '00000000-0000-4000-8000-0000000000e2',
      lastSeenAt: null,
      name: 'Caisse 2',
      online: false,
    },
  ];
  const job: PrintJob = {
    createdAt: '2026-12-11T10:00:00.000Z',
    error: null,
    finishedAt: null,
    id: '00000000-0000-4000-8000-0000000000f1',
    kind: 'ticket',
    printerId: '00000000-0000-4000-8000-0000000000e2',
    saleId: '00000000-0000-4000-8000-0000000000a1',
    state: 'pending',
  };
  const onChoose = vi.fn();
  const onPrint = vi.fn(() => Promise.resolve(true));
  const props = {
    busy: false,
    delivery: undefined,
    downloading: false,
    email: undefined,
    onClose: vi.fn(),
    onDownload: vi.fn(() => Promise.resolve(true)),
    onEmail: vi.fn(() => Promise.resolve(true)),
    sending: false,
    totalCents: 240,
  };
  const printing = { onChoose, onPrint, printers, printing: false, printJob: null };
  const { rerender } = render(
    <TicketDialog {...props} printing={{ ...printing, stationPrinter: '' }} />,
  );

  const print = () =>
    screen.getByRole<HTMLButtonElement>('button', { name: /^Imprimer le ticket/u });
  expect(print().disabled).toBe(true);
  expect(screen.getByRole('button', { name: /^Télécharger le ticket/u })).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Imprimante de ce poste'), {
    target: { value: printers[1]?.id },
  });
  expect(onChoose).toHaveBeenCalledWith(printers[1]?.id);

  rerender(<TicketDialog {...props} printing={{ ...printing, stationPrinter: job.printerId }} />);
  expect(print().textContent).toContain('Caisse 2 (hors ligne)');
  fireEvent.click(print());
  expect(await screen.findByRole('heading', { name: 'Impression en cours' })).toBeTruthy();
  expect(onPrint).toHaveBeenCalledOnce();

  rerender(
    <TicketDialog
      {...props}
      printing={{
        ...printing,
        printJob: { ...job, state: 'failed' },
        stationPrinter: job.printerId,
      }}
    />,
  );
  expect(screen.getByRole('heading', { name: 'Échec de l’impression' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Réimprimer (duplicata)' }));
  expect(onPrint).toHaveBeenCalledTimes(2);
});

it('émet la facture en deux étapes puis propose son téléchargement et son envoi', () => {
  const onIssue = vi.fn();
  const onEmail = vi.fn();
  const props = {
    busy: false,
    defaults: { address: '12 rue des Lilas', name: 'Camille Martin' },
    downloading: false,
    email: 'client@example.com',
    issuing: false,
    onClose: vi.fn(),
    onDownload: vi.fn(),
    onEmail,
    onIssue,
    sending: false,
  };
  const { rerender } = render(<InvoiceDialog {...props} delivery={undefined} issued={false} />);

  expect(screen.getByLabelText<HTMLInputElement>('Nom du client').value).toBe('Camille Martin');
  fireEvent.change(screen.getByLabelText('Nom du client'), { target: { value: 'Client Test' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));
  expect(screen.getByLabelText<HTMLInputElement>('Adresse postale de facturation').value).toBe(
    '12 rue des Lilas',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Émettre la facture' }));
  expect(onIssue).toHaveBeenCalledWith({ address: '12 rue des Lilas', name: 'Client Test' });

  rerender(<InvoiceDialog {...props} delivery={delivery} issued />);
  expect(currentStep()).toBe('Facture');
  fireEvent.click(screen.getByRole('button', { name: 'Vérifier l’envoi de la facture' }));
  expect(onEmail).toHaveBeenCalledOnce();
});
