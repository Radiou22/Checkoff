import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import type { Article, Stock } from '@checkoff/contracts';

import { ApiError } from './api.js';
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
  render(<StockPage api={api} onExpired={vi.fn()} />);

  fireEvent.click(await screen.findByRole('button', { name: /Pommes Pink Lady/u }));
  const save = screen.getByRole('button', { name: 'Enregistrer le stock' });
  fireEvent.change(screen.getByLabelText('Quantité en stock'), { target: { value: '12' } });
  fireEvent.click(save);

  expect((await screen.findByRole('alert')).textContent).toContain('stock a changé');
  expect(api.setStock).toHaveBeenLastCalledWith(article.gencod, 12, 5);
  const updatedInput = screen.getByLabelText<HTMLInputElement>('Quantité en stock');
  expect(updatedInput.value).toBe('4');

  fireEvent.change(updatedInput, { target: { value: '12' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enregistrer le stock' }));
  expect((await screen.findByRole('status')).textContent).toBe('Stock enregistré.');
  expect(api.setStock).toHaveBeenLastCalledWith(article.gencod, 12, 4);
  expect(screen.getByRole('button', { name: /Pommes Pink Lady.*12/u })).toBeTruthy();
});
