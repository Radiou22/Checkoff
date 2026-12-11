import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import type { Article, Stock } from '@checkoff/contracts';

import { ApiError } from './api.js';
import { createLive } from './live.js';
import { StockPage } from './stock-page.js';

afterEach(cleanup);

it('recharge la quantité après une vente concurrente et l’utilise au nouvel enregistrement', async () => {
  const article: Article = {
    brand: 'Verger',
    category: 'Fruits',
    gencod: '3760123456789',
    name: 'Pommes Pink Lady',
    unitPriceCents: 240,
    vatRateBps: 550,
  };
  const stock: Stock = { available: 5, gencod: article.gencod, onHand: 5, reserved: 0 };
  const api = {
    articles: vi.fn().mockResolvedValue([article]),
    inventory: vi.fn().mockResolvedValue([stock]),
    setStock: vi
      .fn()
      .mockRejectedValueOnce(new ApiError(409, 'Le stock a changé pendant la saisie.'))
      .mockResolvedValueOnce({ ...stock, available: 12, onHand: 12 }),
    stock: vi.fn().mockResolvedValue({ ...stock, available: 4, onHand: 4 }),
  };
  render(<StockPage api={api} live={createLive()} onExpired={vi.fn()} />);

  fireEvent.click(await screen.findByRole('button', { name: /Pommes Pink Lady/u }));
  fireEvent.change(screen.getByLabelText('Quantité en stock'), { target: { value: '12' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));
  expect(screen.getAllByRole('definition').map(({ textContent }) => textContent)).toEqual([
    '5',
    '12',
    '+7',
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'Enregistrer le stock' }));

  // Conflit : la confirmation montre aussitôt le stock relu et l'écart recalculé.
  expect((await screen.findByRole('alert')).textContent).toContain('stock a changé');
  expect(api.setStock).toHaveBeenLastCalledWith(article.gencod, 12, 5);
  const summary = screen.getAllByRole('definition').map(({ textContent }) => textContent);
  expect(summary).toEqual(['4', '12', '+8']);

  fireEvent.click(screen.getByRole('button', { name: 'Enregistrer le stock' }));
  expect((await screen.findByRole('status')).textContent).toBe('Stock enregistré.');
  expect(api.setStock).toHaveBeenLastCalledWith(article.gencod, 12, 4);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('button', { name: /Pommes Pink Lady.*12/u })).toBeTruthy();
});

it('suit le stock vendu ou corrigé sur un autre poste', async () => {
  const article: Article = {
    brand: 'Verger',
    category: 'Fruits',
    gencod: '3760123456789',
    name: 'Pommes Pink Lady',
    unitPriceCents: 240,
    vatRateBps: 550,
  };
  const stock: Stock = { available: 5, gencod: article.gencod, onHand: 5, reserved: 0 };
  const api = {
    articles: vi.fn().mockResolvedValue([article]),
    inventory: vi.fn().mockResolvedValue([stock]),
    setStock: vi.fn(),
    stock: vi.fn(),
  };
  const live = createLive();
  render(<StockPage api={api} live={live} onExpired={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: /Pommes Pink Lady.*5/u }));

  act(() => {
    live.emit({ stock: { ...stock, available: 3, onHand: 3 }, type: 'stock' });
  });
  expect(screen.getByRole('button', { name: /Pommes Pink Lady.*3/u })).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>('Quantité en stock').value).toBe('3');
});

it('affiche en kilogrammes le stock d’un article vendu au poids', async () => {
  const apples: Article = {
    brand: 'Vrac',
    category: 'Fruits',
    gencod: '2000000000015',
    name: 'Pommes Gala',
    soldByWeight: true,
    unitPriceCents: 399,
    vatRateBps: 550,
  };
  const api = {
    articles: vi.fn().mockResolvedValue([apples]),
    inventory: vi
      .fn()
      .mockResolvedValue([{ available: 4258, gencod: apples.gencod, onHand: 4258, reserved: 0 }]),
    setStock: vi.fn(),
    stock: vi.fn(),
  };
  render(<StockPage api={api} live={createLive()} onExpired={vi.fn()} />);

  fireEvent.click(await screen.findByRole('button', { name: /Pommes Gala.*4,258 kg/u }));
  expect(screen.getByLabelText<HTMLInputElement>('Quantité en stock (g)').value).toBe('4258');
});

it('sélectionne la quantité à l’ouverture d’un article pour la remplacer directement', async () => {
  const articles: Article[] = ['3760123456789', '3017620422003'].map((gencod, index) => ({
    brand: 'Verger',
    category: 'Fruits',
    gencod,
    name: index ? 'Pâte à tartiner' : 'Pommes Pink Lady',
    unitPriceCents: 240,
    vatRateBps: 550,
  }));
  const api = {
    articles: vi.fn().mockResolvedValue(articles),
    inventory: vi
      .fn()
      .mockResolvedValue(
        articles.map(({ gencod }) => ({ available: 5, gencod, onHand: 5, reserved: 0 })),
      ),
    setStock: vi.fn(),
    stock: vi.fn(),
  };
  const select = vi.spyOn(HTMLInputElement.prototype, 'select');
  render(<StockPage api={api} live={createLive()} onExpired={vi.fn()} />);

  for (const name of [/Pommes Pink Lady/u, /Pâte à tartiner/u]) {
    fireEvent.click(await screen.findByRole('button', { name }));
    const input = screen.getByLabelText<HTMLInputElement>('Quantité en stock');
    expect(select.mock.contexts.at(-1)).toBe(input);
    expect(document.activeElement).toBe(input);
    fireEvent.click(screen.getByRole('button', { name: 'Fermer' }));
  }
  expect(select).toHaveBeenCalledTimes(2);
});
