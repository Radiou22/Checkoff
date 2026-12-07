import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import type { Article, ImportedArticle } from '@checkoff/contracts';

import { AdminProducts } from './admin-products.js';
import { ApiError } from './api.js';

afterEach(cleanup);

it('importe un GENCOD avec son zéro initial et configure les conditions de vente', async () => {
  const article: Article = {
    brand: 'Verger',
    category: 'Confiseries',
    gencod: '0012345678901',
    name: 'Produit importé',
    source: 'openfoodfacts',
    unitPriceCents: null,
    vatRateBps: null,
  };
  const imported: ImportedArticle = {
    article,
    onHand: 0,
    reference: { details: null, fetchedAt: null, quantity: '400 g' },
  };
  const configured: Article = { ...article, unitPriceCents: 345, vatRateBps: 550 };
  const api = {
    configureArticle: vi.fn().mockResolvedValue(configured),
    importArticle: vi.fn().mockResolvedValue(imported),
    stock: vi.fn(),
  };
  const onSaved = vi.fn();
  render(<AdminProducts api={api} onExpired={vi.fn()} onSaved={onSaved} />);
  fireEvent.change(screen.getByLabelText('GENCOD'), { target: { value: article.gencod } });
  fireEvent.click(screen.getByRole('button', { name: 'Importer le produit' }));
  expect(await screen.findByRole('heading', { name: article.name })).toBeTruthy();
  expect(api.importArticle).toHaveBeenCalledWith('0012345678901');
  expect(onSaved).toHaveBeenCalledWith(article);

  fireEvent.change(screen.getByLabelText('Prix TTC (€)'), { target: { value: '3,45' } });
  fireEvent.change(screen.getByLabelText('TVA (%)'), { target: { value: '5,5' } });
  fireEvent.change(screen.getByLabelText('Stock'), { target: { value: '12' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enregistrer le prix et le stock' }));
  expect((await screen.findByRole('status')).textContent).toContain('enregistrés');
  expect(api.configureArticle).toHaveBeenCalledWith(article.gencod, {
    expectedOnHand: 0,
    onHand: 12,
    unitPriceCents: 345,
    vatRateBps: 550,
  });
  expect(onSaved).toHaveBeenLastCalledWith(configured);
});

it('recharge le stock réel au lieu d’écraser une vente faite pendant la saisie', async () => {
  const article: Article = {
    brand: 'Verger',
    category: 'Fruits',
    gencod: '3760123456789',
    name: 'Produit en vente',
    source: 'openfoodfacts',
    unitPriceCents: 240,
    vatRateBps: 550,
  };
  const configured: Article = { ...article, unitPriceCents: 250 };
  const api = {
    configureArticle: vi
      .fn()
      .mockRejectedValueOnce(new ApiError(409, 'Le stock a changé pendant la saisie.'))
      .mockResolvedValueOnce(configured),
    importArticle: vi.fn().mockResolvedValue({ article, onHand: 5, reference: null }),
    stock: vi
      .fn()
      .mockResolvedValue({ available: 4, gencod: article.gencod, onHand: 4, reserved: 0 }),
  };
  render(<AdminProducts api={api} onExpired={vi.fn()} onSaved={vi.fn()} />);
  fireEvent.change(screen.getByLabelText('GENCOD'), { target: { value: article.gencod } });
  fireEvent.click(screen.getByRole('button', { name: 'Importer le produit' }));
  await screen.findByRole('heading', { name: article.name });

  fireEvent.change(screen.getByLabelText('Prix TTC (€)'), { target: { value: '2,50' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enregistrer le prix et le stock' }));
  expect((await screen.findByRole('alert')).textContent).toContain('stock a changé');
  expect(api.configureArticle).toHaveBeenLastCalledWith(article.gencod, {
    expectedOnHand: 5,
    onHand: 5,
    unitPriceCents: 250,
    vatRateBps: 550,
  });
  expect(screen.getByLabelText<HTMLInputElement>('Stock').value).toBe('4');
  expect(screen.getByLabelText<HTMLInputElement>('Prix TTC (€)').value).toBe('2,50');

  fireEvent.click(screen.getByRole('button', { name: 'Enregistrer le prix et le stock' }));
  expect((await screen.findByRole('status')).textContent).toContain('enregistrés');
  expect(api.configureArticle).toHaveBeenLastCalledWith(article.gencod, {
    expectedOnHand: 4,
    onHand: 4,
    unitPriceCents: 250,
    vatRateBps: 550,
  });
});
