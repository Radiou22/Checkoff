import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import type { ScanOutcome } from './camera-scanner.js';
import { CameraScanner } from './camera-scanner.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('signale un accès caméra refusé et coupe une autorisation reçue après désactivation', async () => {
  const track = Object.assign(new EventTarget(), { stop: vi.fn() });
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
  let grant: ((camera: typeof stream) => void) | undefined;
  const pending = new Promise<typeof stream>((resolve) => {
    grant = resolve;
  });
  const getUserMedia = vi
    .fn()
    .mockRejectedValueOnce(new DOMException('Refus', 'NotAllowedError'))
    .mockReturnValueOnce(pending);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  const onCode = vi.fn<() => Promise<ScanOutcome>>();
  render(<CameraScanner onCode={onCode} paused={false} />);

  const camera = screen.getByRole('switch', { name: 'Caméra' });
  fireEvent.click(camera);
  expect((await screen.findByRole('alert')).textContent).toMatch(/Autorise la caméra/u);
  expect(camera.getAttribute('aria-checked')).toBe('false');

  fireEvent.click(camera);
  expect(getUserMedia).toHaveBeenCalledTimes(2);
  expect(camera.getAttribute('aria-busy')).toBe('true');
  expect(camera).toHaveProperty('disabled', true);
  fireEvent.click(screen.getByRole('button', { name: 'Annuler' }));
  await act(async () => {
    if (!grant) throw new Error('Le flux de caméra n’a pas été préparé.');
    grant(stream);
  });

  expect(track.stop).toHaveBeenCalledOnce();
  expect(camera.getAttribute('aria-checked')).toBe('false');
  expect(onCode).not.toHaveBeenCalled();
});
