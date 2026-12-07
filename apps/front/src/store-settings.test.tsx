import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import type { StoreProfile, StoreUpdate } from '@checkoff/contracts';

import { checkoutApi } from './api.js';
import { StoreSettings } from './store-settings.js';

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAD0lEQVR4nGNQwgEYhpYEAPdPGYFVR+BaAAAAAElFTkSuQmCC';
const initial: StoreProfile = { address: '', logo: null, name: 'Checkoff', taxId: '' };

function renderSettings(request: typeof fetch) {
  vi.stubGlobal('fetch', request);
  const onExpired = vi.fn();
  render(<StoreSettings api={checkoutApi('test-token')} onExpired={onExpired} />);

  return onExpired;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('prévisualise, conserve puis retire le logo sans ressaisir la fiche magasin', async () => {
  let profile = initial;
  const updates: StoreUpdate[] = [];
  const request = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    expect(input).toBe('/api/store');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-token');
    if (init?.method !== 'PUT') return Response.json(profile);

    if (typeof init.body !== 'string') throw new Error('Le corps de la requête doit être du JSON.');
    const update = JSON.parse(init.body) as StoreUpdate;
    updates.push(update);
    profile = { ...update, logo: update.logo === undefined ? profile.logo : update.logo };
    return Response.json(profile);
  });
  renderSettings(request);

  const name = await screen.findByLabelText('Nom du magasin');
  fireEvent.change(name, { target: { value: 'Épicerie des Lilas' } });
  fireEvent.change(screen.getByLabelText('Adresse du magasin'), {
    target: { value: '12 rue des Lilas\n75000 Paris' },
  });
  fireEvent.change(screen.getByLabelText('Identifiant fiscal'), {
    target: { value: 'FR00123456789' },
  });

  const field = screen.getByLabelText('Logo du ticket');
  const picker = vi.spyOn(HTMLInputElement.prototype, 'click');
  fireEvent.click(screen.getByRole('button', { name: 'Choisir un logo' }));
  expect(picker).toHaveBeenCalledOnce();

  const invalid = new File(['texte'], 'logo.txt', { type: 'text/plain' });
  fireEvent.change(field, { target: { files: [invalid] } });
  expect((await screen.findByRole('alert')).textContent).toMatch(/PNG ou JPEG/u);

  const file = new File([new Uint8Array(Buffer.from(png, 'base64'))], 'logo.png', {
    type: 'image/png',
  });
  fireEvent.change(field, { target: { files: [file] } });
  const preview = await screen.findByRole('img', { name: 'Logo du magasin' });
  expect(preview.getAttribute('src')).toBe('data:image/png;base64,' + png);
  expect(updates).toHaveLength(0);

  const save = screen.getByRole('button', { name: 'Enregistrer la fiche magasin' });
  fireEvent.click(save);
  expect((await screen.findByRole('status')).textContent).toBe('Fiche magasin enregistrée.');
  expect(updates[0]).toEqual({
    address: '12 rue des Lilas\n75000 Paris',
    logo: png,
    name: 'Épicerie des Lilas',
    taxId: 'FR00123456789',
  });

  fireEvent.change(name, { target: { value: 'Épicerie du Marché' } });
  fireEvent.click(save);
  expect((await screen.findByRole('status')).textContent).toBe('Fiche magasin enregistrée.');
  expect(updates[1]).not.toHaveProperty('logo');
  expect(screen.getByRole('img', { name: 'Logo du magasin' })).toBeTruthy();

  fireEvent.click(await screen.findByRole('button', { name: 'Retirer le logo' }));
  expect(screen.queryByRole('img', { name: 'Logo du magasin' })).toBeNull();
  fireEvent.click(save);
  expect((await screen.findByRole('status')).textContent).toBe('Fiche magasin enregistrée.');
  expect(updates[2]).toMatchObject({ logo: null, name: 'Épicerie du Marché' });
});

it('permet de relancer le chargement et signale une session expirée lors de l’enregistrement', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json(
        { error: { code: 'offline', message: 'Service indisponible.' } },
        { status: 503 },
      ),
    )
    .mockResolvedValueOnce(Response.json(initial))
    .mockResolvedValueOnce(
      Response.json(
        { error: { code: 'invalid_session', message: 'Session expirée.' } },
        { status: 401 },
      ),
    );
  const onExpired = renderSettings(request);

  expect((await screen.findByRole('alert')).textContent).toBe('Service indisponible.');
  fireEvent.click(await screen.findByRole('button', { name: 'Réessayer' }));
  expect((await screen.findByLabelText<HTMLInputElement>('Nom du magasin')).value).toBe(
    initial.name,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Enregistrer la fiche magasin' }));
  await waitFor(() => {
    expect(onExpired).toHaveBeenCalledOnce();
  });
});
