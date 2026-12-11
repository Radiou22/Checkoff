import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import type { Printer, PrintJob } from '@checkoff/contracts';

import { ApiError } from './api.js';
import { PrinterSettings } from './printer-settings.js';
import { printNotice } from './use-register.js';

afterEach(cleanup);

const counter: Printer = {
  id: '00000000-0000-4000-8000-0000000000a1',
  lastSeenAt: null,
  name: 'Caisse 1',
  online: true,
};

it('déclare une imprimante, montre son jeton une seule fois et la révoque', async () => {
  const created: Printer = {
    ...counter,
    id: '00000000-0000-4000-8000-0000000000a2',
    name: 'Caisse 2',
    online: false,
  };
  const api = {
    createPrinter: vi.fn(() => Promise.resolve({ printer: created, token: 'ckp_secret' })),
    printers: vi.fn(() => Promise.resolve([counter])),
    revokePrinter: vi.fn(() => Promise.resolve()),
  };
  render(<PrinterSettings api={api} onExpired={vi.fn()} />);
  expect(await screen.findByText('Caisse 1')).toBeDefined();
  expect(screen.getByText('En ligne')).toBeDefined();

  fireEvent.change(screen.getByLabelText('Nom de l’imprimante'), {
    target: { value: ' Caisse 2 ' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Ajouter l’imprimante' }));
  expect(await screen.findByText('ckp_secret')).toBeDefined();
  expect(api.createPrinter).toHaveBeenCalledWith('Caisse 2');
  expect(screen.getByText('Hors ligne')).toBeDefined();

  const [, revoke] = screen.getAllByRole('button', { name: 'Révoquer' });
  if (!revoke) throw new Error('Bouton de révocation absent.');
  fireEvent.click(revoke);
  await waitFor(() => {
    expect(screen.queryByText('ckp_secret')).toBeNull();
  });
  expect(api.revokePrinter).toHaveBeenCalledWith(created.id);
  expect(screen.queryByText('Caisse 2')).toBeNull();
});

it('affiche l’erreur de l’API et renvoie à la connexion quand la session expire', async () => {
  const onExpired = vi.fn();
  const api = {
    createPrinter: vi.fn(() =>
      Promise.reject(new ApiError(409, 'Une imprimante porte déjà ce nom.', 'printer_name_taken')),
    ),
    printers: vi.fn(() => Promise.resolve([counter])),
    revokePrinter: vi.fn(() => Promise.reject(new ApiError(401, 'Expirée.', 'auth_required'))),
  };
  render(<PrinterSettings api={api} onExpired={onExpired} />);
  await screen.findByText('Caisse 1');
  fireEvent.change(screen.getByLabelText('Nom de l’imprimante'), { target: { value: 'Caisse 1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Ajouter l’imprimante' }));
  expect((await screen.findByRole('alert')).textContent).toContain('porte déjà ce nom');
  fireEvent.click(screen.getByRole('button', { name: 'Révoquer' }));
  await waitFor(() => {
    expect(onExpired).toHaveBeenCalledOnce();
  });
});

it('prévient quand l’imprimante du poste est hors ligne', () => {
  const job: PrintJob = {
    createdAt: new Date(0).toISOString(),
    error: null,
    finishedAt: null,
    id: '00000000-0000-4000-8000-0000000000b1',
    kind: 'duplicate',
    printerId: counter.id,
    saleId: '00000000-0000-4000-8000-0000000000c1',
    state: 'pending',
  };
  expect(printNotice(job, [counter])).toBe('Duplicata envoyé à l’imprimante Caisse 1.');
  expect(printNotice({ ...job, kind: 'ticket' }, [{ ...counter, online: false }])).toBe(
    'Ticket envoyé : l’imprimante Caisse 1 est hors ligne, il sortira à son retour.',
  );
  expect(printNotice(job, [])).toBe('Duplicata envoyé à l’imprimante.');
});
