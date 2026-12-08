import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Article, PricedArticle, Sale } from '@checkoff/contracts';
import { calculate } from '@checkoff/contracts';

import { ArticleCard, Basket, Catalog, Keypad, LoginForm, tenderedCents } from './components.js';

const apples: PricedArticle = {
  brand: 'Verger',
  category: 'Fruits',
  gencod: '0000123456789',
  name: 'Pommes Pink Lady',
  unitPriceCents: 240,
  vatRateBps: 550,
};
const bread: PricedArticle = {
  ...apples,
  category: 'Boulangerie',
  gencod: '0000123456796',
  name: 'Pain de campagne',
};
const date = new Date().toISOString();
const sale: Sale = {
  cashierId: 'b',
  createdAt: date,
  id: 'a',
  loyaltyCode: null,
  paidAt: null,
  payment: null,
  pendingPayment: null,
  status: 'open',
  ...calculate([{ ...apples, quantity: 2 }]),
};

afterEach(cleanup);

describe('interface caisse', () => {
  it('recherche avec ou sans accent et permet le choix manuel', () => {
    const pick = vi.fn();
    render(
      <Catalog choose={pick} disabled={false} items={[apples, { ...bread, name: 'Pain doré' }]} />,
    );
    fireEvent.change(screen.getByLabelText('Rechercher un article'), {
      target: { value: 'pain dore' },
    });
    expect(screen.queryByRole('button', { name: /Pommes/u })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Pain doré/u }));
    expect(pick).toHaveBeenCalledOnce();
  });

  it('transmet les touches de validation et effacement et réserve le point au paiement', () => {
    const key = vi.fn();
    const { rerender } = render(<Keypad decimal={false} disabled={false} onKey={key} />);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '.' }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '00' }));
    fireEvent.click(screen.getByRole('button', { name: 'Effacer le dernier chiffre' }));
    fireEvent.click(screen.getByRole('button', { name: 'Entrée' }));
    expect(key.mock.calls).toEqual([['00'], ['⌫'], ['Entrée']]);
    rerender(<Keypad decimal disabled={false} onKey={key} />);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '.' }).disabled).toBe(false);
  });

  it('affiche le TTC et bloque les mutations d’une vente payée', () => {
    const change = vi.fn();
    const { rerender } = render(<Basket busy={false} change={change} sale={sale} />);
    expect(screen.getAllByText(/4,80/u)).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Retirer un Pommes Pink Lady' }));
    expect(change).toHaveBeenCalledWith(apples.gencod, 1);
    rerender(<Basket busy={false} change={change} sale={{ ...sale, status: 'paid' }} />);
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Ajouter un Pommes Pink Lady' })
        .disabled,
    ).toBe(true);
  });

  it('soumet les identifiants et affiche une erreur métier', async () => {
    const connect = vi.fn().mockRejectedValue(new Error('Identifiants incorrects.'));
    render(<LoginForm onLogin={connect} />);
    fireEvent.change(screen.getByLabelText('Identifiant'), { target: { value: 'admin' } });
    fireEvent.change(screen.getByLabelText('Mot de passe'), { target: { value: 'bad-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Identifiants incorrects.');
    expect(connect).toHaveBeenCalledWith('admin', 'bad-password');
  });

  it.each([
    ['10,30', 1030],
    ['0.01', 1],
    ['12', 1200],
    ['10,109', null],
    ['1e2', null],
    ['-5', null],
  ])('convertit la saisie espèces %s sans arrondi flottant', (input, expected) => {
    expect(tenderedCents(input)).toBe(expected);
  });
});

describe('photo des articles', () => {
  const photo =
    'https://images.openfoodfacts.org/images/products/376/012/345/6789/front_fr.2.200.jpg';
  const apple: Article = {
    brand: 'Verger',
    category: 'Fruits',
    gencod: '3760123456789',
    imageUrl: photo,
    name: 'Pomme',
    unitPriceCents: 80,
    vatRateBps: 550,
  };

  it('montre la photo de l’article en caisse et revient au pictogramme si elle ne charge pas', () => {
    const { container } = render(<Catalog choose={vi.fn()} disabled={false} items={[apple]} />);
    const image = container.querySelector('.product-glyph img');
    expect(image?.getAttribute('src')).toBe(photo);
    expect(image?.getAttribute('referrerpolicy')).toBe('no-referrer');

    if (image) fireEvent.error(image);
    expect(container.querySelector('.product-glyph img')).toBeNull();
    expect(container.querySelector('.product-glyph')?.textContent).toBe('🍎');
  });

  it('montre la photo de l’article sélectionné, ou le pictogramme sans photo', () => {
    const { container, rerender } = render(<ArticleCard article={apple} />);
    expect(container.querySelector('.article-visual img')?.getAttribute('src')).toBe(photo);

    rerender(<ArticleCard article={{ ...apple, imageUrl: null }} />);
    expect(container.querySelector('.article-visual img')).toBeNull();
    expect(container.querySelector('.article-visual')?.textContent).toBe('🍎');

    rerender(<ArticleCard article={null} />);
    expect(container.querySelector('.article-visual')?.textContent).toBe('▦');
  });
});
