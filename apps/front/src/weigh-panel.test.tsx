import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import type { Article, ScaleReading } from '@checkoff/contracts';

import { ApiError } from './api.js';
import type { ScaleApi } from './weigh-panel.js';
import { isMac, typedGrams, useScale, WeighPanel } from './weigh-panel.js';

const apples: Article & { unitPriceCents: number } = {
  brand: 'Vrac',
  category: 'Fruits',
  gencod: '2000000000015',
  name: 'Pommes Gala',
  soldByWeight: true,
  unitPriceCents: 399,
  vatRateBps: 550,
};

const live = (grams: number, touching = true) => ({
  reading: { grams, stable: true, touching },
  status: 'live' as const,
});

function panel(scale: Parameters<typeof WeighPanel>[0]['scale'], trackpad = true) {
  const onConfirm = vi.fn();
  const onError = vi.fn();
  const props = { article: apples, busy: false, onCancel: vi.fn(), onConfirm, onError, trackpad };
  const view = render(<WeighPanel {...props} scale={scale} />);
  return {
    ...props,
    rerender: (next: typeof scale) => {
      view.rerender(<WeighPanel {...props} scale={next} />);
    },
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('lit un poids saisi en grammes ou en kilogrammes', () => {
  expect(typedGrams('742')).toBe(742);
  expect(typedGrams(' 0,742 ')).toBe(742);
  expect(typedGrams('1.5')).toBe(1500);
  expect(typedGrams('0')).toBeNull();
  expect(typedGrams('10001')).toBeNull();
  expect(typedGrams('0,0001')).toBeNull();
  expect(typedGrams('abc')).toBeNull();
});

it('pèse le doigt au premier Entrée puis ajoute l’aliment seul au second', () => {
  const { onConfirm, onError, rerender } = panel(live(40));

  expect(screen.getByText(/1\. Pose un doigt/u)).toBeTruthy();
  fireEvent.keyDown(globalThis.window, { key: 'Enter' });
  expect(screen.getByText(/2\. Garde le doigt posé/u)).toBeTruthy();

  // Doigt et aliment : 40 g + 742 g. Le panneau affiche l'aliment seul et son prix au kilo.
  rerender(live(782));
  expect(screen.getByText('0,742 kg')).toBeTruthy();
  expect(screen.getByText(/2,96/u)).toBeTruthy();
  fireEvent.keyDown(globalThis.window, { key: 'Enter' });

  expect(onConfirm).toHaveBeenCalledWith(742);
  expect(onError).not.toHaveBeenCalled();
});

it('refuse de peser sans doigt ou sans aliment et permet de recommencer', () => {
  const { onConfirm, onError, rerender } = panel(live(0, false));

  fireEvent.click(screen.getByRole('button', { name: 'Peser le doigt (Entrée)' }));
  expect(onError).toHaveBeenLastCalledWith(
    'Pose un doigt légèrement sur le trackpad, puis appuie sur Entrée.',
  );

  rerender(live(40));
  fireEvent.click(screen.getByRole('button', { name: 'Peser le doigt (Entrée)' }));
  fireEvent.click(screen.getByRole('button', { name: 'Peser l’aliment (Entrée)' }));
  expect(onError).toHaveBeenLastCalledWith(
    'Aucun aliment détecté : pose-le sur le trackpad en gardant le doigt posé.',
  );

  fireEvent.click(screen.getByRole('button', { name: 'Recommencer' }));
  expect(screen.getByRole('button', { name: 'Peser le doigt (Entrée)' })).toBeTruthy();
  expect(onConfirm).not.toHaveBeenCalled();
});

it('laisse la touche Entrée au champ de saisie manuelle', () => {
  const { onConfirm, onError } = panel({ status: 'offline' });

  expect(screen.getByText(/Balance trackpad non lancée/u)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Peser/u })).toBeNull();
  const input = screen.getByLabelText(/Poids saisi/u);
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(onError).not.toHaveBeenCalled();

  fireEvent.change(input, { target: { value: 'beaucoup' } });
  fireEvent.click(screen.getByRole('button', { name: 'Ajouter ce poids' }));
  expect(onError).toHaveBeenLastCalledWith(
    'Saisis un poids entre 1 g et 10,000 kg, par exemple 742.',
  );

  fireEvent.change(input, { target: { value: '0,250' } });
  fireEvent.click(screen.getByRole('button', { name: 'Ajouter ce poids' }));
  expect(onConfirm).toHaveBeenCalledWith(250);
});

it('suit la balance, signale son absence et la retente', async () => {
  vi.useFakeTimers();
  let send: ((reading: ScaleReading) => void) | undefined;
  const scale = vi
    .fn<ScaleApi['scale']>()
    .mockRejectedValueOnce(new ApiError(502, 'La balance trackpad n’est pas lancée.'))
    .mockImplementation(async (onReading, signal) => {
      send = onReading;
      await new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => {
          resolve();
        });
      });
    });
  const { rerender, result } = renderHook(
    ({ active }: { active: boolean }) => useScale({ scale }, active),
    { initialProps: { active: true } },
  );

  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(result.current.status).toBe('offline');

  await act(() => vi.advanceTimersByTimeAsync(3000));
  act(() => {
    send?.({ grams: 120, stable: true, touching: true });
  });
  expect(result.current).toEqual(live(120));

  rerender({ active: false });
  expect(result.current.status).toBe('connecting');
});

it('reconnaît un poste Mac, mais pas un iPad ni un PC', () => {
  const cases = [
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', 0, true],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', 5, false],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', 0, false],
  ] as const;
  for (const [userAgent, maxTouchPoints, expected] of cases) {
    vi.stubGlobal('navigator', { maxTouchPoints, userAgent });
    expect(isMac()).toBe(expected);
  }
  vi.unstubAllGlobals();
});

it('ne propose que le poids en grammes hors d’un Mac', () => {
  const { onConfirm, onError } = panel({ status: 'connecting' }, false);

  expect(screen.getByText('Ce poste n’est pas un Mac : saisis le poids en grammes.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Peser/u })).toBeNull();
  const weight = screen.getByLabelText('Poids en grammes');
  fireEvent.change(weight, { target: { value: '0,742' } });
  fireEvent.click(screen.getByRole('button', { name: 'Ajouter ce poids' }));
  expect(onError).toHaveBeenCalledWith(
    'Saisis un poids en grammes entre 1 et 10000, par exemple 742.',
  );
  fireEvent.change(weight, { target: { value: '742' } });
  fireEvent.click(screen.getByRole('button', { name: 'Ajouter ce poids' }));
  expect(onConfirm).toHaveBeenCalledWith(742);
});
