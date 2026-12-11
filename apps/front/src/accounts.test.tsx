import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import type { User } from '@checkoff/contracts';

import { AccountsPage } from './accounts.js';
import { checkoutApi } from './api.js';

const owner: User = {
  active: true,
  builtIn: true,
  id: '7d1f5ad6-2f4c-4b39-9d6f-2d1a1b9a0c01',
  role: 'admin',
  username: 'admin',
};
const cashier: User = {
  active: true,
  builtIn: false,
  id: '7d1f5ad6-2f4c-4b39-9d6f-2d1a1b9a0c02',
  role: 'cashier',
  username: 'caisse.un',
};

interface Call {
  body: unknown;
  method: string;
  path: string;
}

function serve(initial: User[]) {
  let accounts = [...initial];
  const calls: Call[] = [];

  const request = vi.fn(async (input: string, init?: RequestInit) => {
    const path = input;
    const method = init?.method ?? 'GET';
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ body, method, path });

    if (method === 'GET') return Response.json({ items: accounts, nextAfter: null });

    if (method === 'POST') {
      const created = { ...(body as User), active: true, builtIn: false, id: cashier.id };
      accounts = [...accounts, created];
      return Response.json(created, { status: 201 });
    }

    const id = path.split('/').at(-1);
    if (method === 'DELETE') {
      accounts = accounts.filter((account) => account.id !== id);
      return new Response(null, { status: 204 });
    }

    const current = accounts.find((account) => account.id === id);
    const updated = { ...current, ...(body as Partial<User>) } as User;
    accounts = accounts.map((account) => (account.id === id ? updated : account));
    return Response.json(updated);
  });

  vi.stubGlobal('fetch', request);
  return calls;
}

function renderPage(currentUserId = owner.id, currentRole: User['role'] = 'admin') {
  const onExpired = vi.fn();
  render(
    <AccountsPage
      api={checkoutApi('test-token')}
      currentRole={currentRole}
      currentUserId={currentUserId}
      onExpired={onExpired}
    />,
  );
  return onExpired;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('crée un caissier puis le passe chef de caisse sans renvoyer les champs inchangés', async () => {
  const calls = serve([owner]);
  renderPage();

  fireEvent.click(await screen.findByRole('button', { name: 'Ajouter un compte' }));
  fireEvent.change(screen.getByLabelText('Nom d’utilisateur'), {
    target: { value: 'Caisse.Un' },
  });
  fireEvent.change(screen.getByLabelText('Mot de passe'), {
    target: { value: 'caissier-password' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Créer le compte' }));

  expect((await screen.findByRole('status')).textContent).toBe('Compte créé.');
  expect(calls.at(-1)).toEqual({
    body: { password: 'caissier-password', role: 'cashier', username: 'caisse.un' },
    method: 'POST',
    path: '/api/users',
  });

  fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
  expect((await screen.findByRole('status')).textContent).toBe(
    'Aucune modification à enregistrer.',
  );

  const role = screen.getByLabelText<HTMLSelectElement>('Rôle');
  expect([...role.options].map((option) => option.text)).toHaveLength(8);
  fireEvent.change(role, { target: { value: 'head_cashier' } });
  expect(screen.getByText(/voit les ventes de toutes les caisses/u)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));

  await waitFor(() => {
    expect(calls.at(-1)).toEqual({
      body: { role: 'head_cashier' },
      method: 'PATCH',
      path: `/api/users/${cashier.id}`,
    });
  });
  const list = screen.getByRole('region', { name: 'Liste des comptes' });
  expect(await within(list).findByText('Chef de caisse')).toBeTruthy();
});

it('protège le compte principal et supprime un autre compte après confirmation', async () => {
  const calls = serve([owner, cashier]);
  renderPage();

  fireEvent.click(await screen.findByRole('button', { name: /^admin/u }));
  expect(screen.getByText(/Compte du patron principal/u)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Supprimer le compte' })).toBeNull();
  expect(screen.getByLabelText('Rôle')).toHaveProperty('disabled', true);

  fireEvent.click(screen.getByRole('button', { name: /^caisse\.un/u }));
  fireEvent.click(screen.getByRole('button', { name: 'Supprimer le compte' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirmer la suppression' }));

  expect((await screen.findByRole('status')).textContent).toBe('Compte supprimé.');
  expect(calls.at(-1)).toEqual({
    body: undefined,
    method: 'DELETE',
    path: `/api/users/${cashier.id}`,
  });
  expect(screen.queryByRole('button', { name: /^caisse\.un/u })).toBeNull();
});

it('déconnecte l’administrateur qui change son propre mot de passe', async () => {
  serve([owner]);
  const onExpired = renderPage();

  fireEvent.click(await screen.findByRole('button', { name: /^admin/u }));
  fireEvent.change(screen.getByLabelText('Nouveau mot de passe'), {
    target: { value: 'nouveau-mot-de-passe' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));

  await waitFor(() => {
    expect(onExpired).toHaveBeenCalledWith('Tes identifiants ont changé : reconnecte-toi.');
  });
});

it('laisse le gérant gérer les employés mais pas le patron', async () => {
  const manager: User = {
    ...cashier,
    id: '7d1f5ad6-2f4c-4b39-9d6f-2d1a1b9a0c03',
    role: 'manager',
    username: 'gerant',
  };
  serve([owner, manager, cashier]);
  renderPage(manager.id, 'manager');

  fireEvent.click(await screen.findByRole('button', { name: /^admin/u }));
  expect(screen.getByText(/seul le patron peut le modifier/u)).toBeTruthy();
  expect(screen.getByLabelText('Nom d’utilisateur')).toHaveProperty('disabled', true);
  expect(screen.getByRole('button', { name: 'Enregistrer' })).toHaveProperty('disabled', true);
  expect(screen.queryByRole('button', { name: 'Supprimer le compte' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: /^caisse\.un/u }));
  const role = screen.getByLabelText<HTMLSelectElement>('Rôle');
  expect(role.disabled).toBe(false);
  expect([...role.options].map((option) => option.value)).not.toContain('admin');
  expect([...role.options].map((option) => option.value)).not.toContain('manager');
  expect(screen.getByRole('button', { name: 'Supprimer le compte' })).toBeTruthy();
});
