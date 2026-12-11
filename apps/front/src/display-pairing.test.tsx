import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { BinaryBitmap, HybridBinarizer, QRCodeReader, RGBLuminanceSource } from '@zxing/library';
import { afterEach, expect, it, vi } from 'vitest';

import type { DisplayPairing } from '@checkoff/contracts';

import { DisplayPairingDialog, displayUrl, qrModules } from './display-pairing.js';
import { createLive } from './live.js';

afterEach(cleanup);

const pairing = (id: string): DisplayPairing => ({
  expiresAt: new Date(0).toISOString(),
  id,
  token: 'ckd_' + id.slice(-4),
});
const first = '00000000-0000-4000-8000-0000000000d1';
const second = '00000000-0000-4000-8000-0000000000d2';

it('code l’adresse de l’afficheur dans un QR code lisible', () => {
  const url = displayUrl('ckd_abc-DEF_123', 'https://caisse.example');
  expect(url).toBe('https://caisse.example/afficheur#ckd_abc-DEF_123');
  // Relu par le décodeur de la caméra, à 4 pixels par module.
  const modules = qrModules(url);
  const scale = 4;
  const size = modules.length * scale;
  const pixels = new Uint8ClampedArray(size * size);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++)
      pixels[y * size + x] = modules[Math.floor(y / scale)]?.[Math.floor(x / scale)] ? 0 : 255;
  const bitmap = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(pixels, size, size)));
  expect(new QRCodeReader().decode(bitmap).getText()).toBe(url);
});

it('appaire un téléphone, voit qu’il est relié, puis le dissocie', async () => {
  const live = createLive();
  const api = {
    pairDisplay: vi
      .fn<() => Promise<DisplayPairing>>()
      .mockResolvedValueOnce(pairing(first))
      .mockResolvedValueOnce(pairing(second)),
    unpairDisplays: vi.fn(() => Promise.resolve()),
  };
  const onClose = vi.fn();
  render(<DisplayPairingDialog api={api} live={live} onClose={onClose} />);
  expect(await screen.findByRole('img', { name: 'QR code d’appairage' })).toBeDefined();
  expect(screen.getByText('En attente du téléphone…')).toBeDefined();

  // Un autre téléphone ne change rien ; celui de ce QR code, si.
  act(() => {
    live.emit({ connected: true, displayId: second, type: 'display' });
  });
  expect(screen.getByText('En attente du téléphone…')).toBeDefined();
  act(() => {
    live.emit({ connected: true, displayId: first, type: 'display' });
  });
  expect(screen.getByText('Téléphone relié à la caisse.')).toBeDefined();

  fireEvent.click(screen.getByRole('button', { name: 'Nouveau QR code' }));
  await waitFor(() => {
    expect(screen.getByText('En attente du téléphone…')).toBeDefined();
  });
  expect(api.pairDisplay).toHaveBeenCalledTimes(2);

  fireEvent.click(screen.getByRole('button', { name: 'Dissocier les téléphones' }));
  expect((await screen.findByRole('status')).textContent).toBe(
    'Téléphones dissociés de la caisse.',
  );
  expect(api.unpairDisplays).toHaveBeenCalledOnce();
  expect(screen.queryByRole('img')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Fermer' }));
  expect(onClose).toHaveBeenCalledOnce();
});

it('affiche l’erreur quand l’appairage est refusé', async () => {
  const api = {
    pairDisplay: vi.fn(() => Promise.reject(new Error('Caisse injoignable.'))),
    unpairDisplays: vi.fn(() => Promise.resolve()),
  };
  render(<DisplayPairingDialog api={api} live={createLive()} onClose={vi.fn()} />);
  expect((await screen.findByRole('alert')).textContent).toBe('Caisse injoignable.');
});
