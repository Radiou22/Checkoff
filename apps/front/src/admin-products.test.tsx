import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import type { Article, ArticlePatch, ArticlePreview, PriceSuggestion } from '@checkoff/contracts';

import { ArticlesPage, pricingNotice } from './admin-products.js';

const createBarcodeReader = vi.hoisted(() => vi.fn());
vi.mock('./barcode-reader.js', () => ({ createBarcodeReader }));

/** Caractères tapés un à un par la douchette. */
function characters(text: string): string[] {
  return [...new Intl.Segmenter().segment(text)].map(({ segment }) => segment);
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const article: Article = {
  brand: 'Verger',
  category: 'Confiseries',
  gencod: '0012345678901',
  name: 'Produit importé',
  source: 'openfoodfacts',
  unitPriceCents: null,
  vatRateBps: null,
};
const noPricing: PriceSuggestion = {
  priceSamples: 0,
  unitPriceCents: null,
  vatRateBps: null,
  vatReason: null,
};

it('préremplit une fiche scannée, la crée puis revient à l’ajout avec la caméra allumée', async () => {
  const preview: ArticlePreview = { article, pricing: noPricing, quantity: '400 g' };
  const configured: Article = { ...article, unitPriceCents: 345, vatRateBps: 550 };
  const api = {
    createArticle: vi.fn().mockResolvedValue(configured),
    deleteArticle: vi.fn(),
    previewArticle: vi.fn().mockResolvedValue(preview),
    updateArticle: vi.fn(),
  };
  const onSaved = vi.fn();
  const stop = vi.fn();
  const getUserMedia = vi.fn(async () => ({
    getTracks: () => [{ stop }],
    getVideoTracks: () => [],
  }));
  createBarcodeReader.mockReturnValue(() => 'https://id.gs1.org/01/00012345678901/10/L123');
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();

  render(
    <ArticlesPage
      api={api}
      articles={[]}
      onDeleted={vi.fn()}
      onExpired={vi.fn()}
      onSaved={onSaved}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Ajouter un article' }));

  vi.useFakeTimers({ toFake: ['clearInterval', 'performance', 'setInterval'] });
  fireEvent.click(screen.getByRole('switch', { name: 'Caméra' }));
  await screen.findByText(/Place le QR code/u);
  await act(() => vi.advanceTimersByTimeAsync(180));

  expect(createBarcodeReader).toHaveBeenCalledWith(true);
  expect(api.previewArticle).toHaveBeenCalledWith(article.gencod);
  expect(screen.getByLabelText<HTMLInputElement>('Nom', { exact: true }).value).toBe(article.name);
  expect(screen.getByLabelText<HTMLInputElement>('Marque').value).toBe(article.brand);
  expect(api.createArticle).not.toHaveBeenCalled();
  expect(onSaved).not.toHaveBeenCalled();
  // La caméra reste allumée, en pause, pendant la saisie de la fiche préremplie.
  expect(stop).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));
  expect(screen.getByLabelText<HTMLInputElement>('Prix TTC (€)').value).toBe('');
  fireEvent.change(screen.getByLabelText('Prix TTC (€)'), { target: { value: '3,45' } });
  fireEvent.change(screen.getByLabelText('TVA (%)'), { target: { value: '5,5' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enregistrer la fiche' }));
  expect((await screen.findByRole('status')).textContent).toBe(
    'Article Produit importé ajouté à la base.',
  );
  expect(api.createArticle).toHaveBeenCalledWith({
    brand: article.brand,
    category: article.category,
    gencod: article.gencod,
    name: article.name,
    soldByWeight: false,
    unitPriceCents: 345,
    useOpenFoodFacts: true,
    vatRateBps: 550,
  });
  expect(api.updateArticle).not.toHaveBeenCalled();
  expect(onSaved).toHaveBeenLastCalledWith(configured);

  // Retour à l'ajout suivant, caméra toujours allumée.
  expect(screen.getByRole('button', { name: 'Rechercher le produit' })).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>('GENCOD').value).toBe('');
  expect(screen.getByRole('switch', { name: 'Caméra' }).getAttribute('aria-checked')).toBe('true');
  expect(stop).not.toHaveBeenCalled();
});

it('refuse un article déjà en base, même par un GENCOD équivalent, et reste sur l’ajout', async () => {
  const api = {
    createArticle: vi.fn(),
    deleteArticle: vi.fn(),
    previewArticle: vi.fn(),
    updateArticle: vi.fn(),
  };
  render(
    <ArticlesPage
      api={api}
      articles={[article]}
      onDeleted={vi.fn()}
      onExpired={vi.fn()}
      onSaved={vi.fn()}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Ajouter un article' }));
  fireEvent.change(screen.getByLabelText('GENCOD'), { target: { value: article.gencod.slice(1) } });
  fireEvent.click(screen.getByRole('button', { name: 'Rechercher le produit' }));

  expect((await screen.findByRole('alert')).textContent).toBe(
    'L’article existe déjà dans la base : Produit importé.',
  );
  expect(screen.getByLabelText<HTMLInputElement>('GENCOD').value).toBe('');
  expect(screen.getByRole('button', { name: 'Rechercher le produit' })).toBeTruthy();
  expect(api.previewArticle).not.toHaveBeenCalled();
  expect(api.createArticle).not.toHaveBeenCalled();
});

it('crée une fiche à partir d’une saisie manuelle dans la base articles', async () => {
  const created = {
    ...article,
    name: 'Sac papier',
    source: null,
    unitPriceCents: 20,
    vatRateBps: 2000,
  };
  const api = {
    createArticle: vi.fn().mockResolvedValue(created),
    deleteArticle: vi.fn(),
    previewArticle: vi.fn(),
    updateArticle: vi.fn(),
  };
  const onSaved = vi.fn();
  render(
    <ArticlesPage
      api={api}
      articles={[]}
      onDeleted={vi.fn()}
      onExpired={vi.fn()}
      onSaved={onSaved}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Ajouter un article' }));
  fireEvent.click(screen.getByRole('button', { name: 'Saisie manuelle' }));
  fireEvent.change(screen.getByLabelText('GENCOD'), { target: { value: created.gencod } });
  fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));
  fireEvent.change(screen.getByLabelText('Nom', { exact: true }), {
    target: { value: created.name },
  });
  fireEvent.change(screen.getByLabelText('Marque'), { target: { value: created.brand } });
  fireEvent.change(screen.getByLabelText('Catégorie'), { target: { value: created.category } });
  fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));
  fireEvent.change(screen.getByLabelText('Prix TTC (€)'), { target: { value: '0,20' } });
  fireEvent.change(screen.getByLabelText('TVA (%)'), { target: { value: '20' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enregistrer la fiche' }));

  expect((await screen.findByRole('status')).textContent).toBe(
    'Article Sac papier ajouté à la base.',
  );
  expect(screen.getByRole('button', { name: 'Rechercher le produit' })).toBeTruthy();
  expect(screen.getByRole('switch', { name: 'Caméra' }).getAttribute('aria-checked')).toBe('false');
  expect(api.createArticle).toHaveBeenCalledWith({
    brand: created.brand,
    category: created.category,
    gencod: created.gencod,
    name: created.name,
    soldByWeight: false,
    unitPriceCents: 20,
    vatRateBps: 2000,
  });
  expect(api.previewArticle).not.toHaveBeenCalled();
  expect(onSaved).toHaveBeenCalledWith(created);
});

it('affiche la photo Open Food Facts trouvée avec le GENCOD saisi sans l’envoyer à la création', async () => {
  const photo =
    'https://images.openfoodfacts.org/images/products/001/234/567/8901/front_fr.4.200.jpg';
  const withPhoto: Article = { ...article, imageUrl: photo };
  const created: Article = { ...withPhoto, unitPriceCents: 199, vatRateBps: 550 };
  const api = {
    createArticle: vi.fn().mockResolvedValue(created),
    deleteArticle: vi.fn(),
    previewArticle: vi
      .fn()
      .mockResolvedValue({ article: withPhoto, pricing: noPricing, quantity: null }),
    updateArticle: vi.fn(),
  };

  const { container } = render(
    <ArticlesPage
      api={api}
      articles={[]}
      onDeleted={vi.fn()}
      onExpired={vi.fn()}
      onSaved={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Ajouter un article' }));
  fireEvent.change(screen.getByLabelText('GENCOD'), { target: { value: article.gencod } });
  fireEvent.click(screen.getByRole('button', { name: 'Rechercher le produit' }));

  await screen.findByText('Photo : Open Food Facts (CC BY-SA)');
  expect(api.previewArticle).toHaveBeenCalledWith(article.gencod);
  expect(container.querySelector('.article-photo img')?.getAttribute('src')).toBe(photo);

  fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));
  fireEvent.change(screen.getByLabelText('Prix TTC (€)'), { target: { value: '1,99' } });
  fireEvent.change(screen.getByLabelText('TVA (%)'), { target: { value: '5,5' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enregistrer la fiche' }));
  await screen.findByText(/Article Produit importé ajouté à la base/u);
  expect(api.createArticle).toHaveBeenCalledWith(
    expect.not.objectContaining({ imageUrl: expect.anything() as unknown }),
  );
});

it('n’affiche pas de cadre photo pour une fiche sans photo', async () => {
  const api = {
    createArticle: vi.fn(),
    deleteArticle: vi.fn(),
    previewArticle: vi.fn().mockResolvedValue({ article, pricing: noPricing, quantity: null }),
    updateArticle: vi.fn(),
  };

  const { container } = render(
    <ArticlesPage
      api={api}
      articles={[]}
      onDeleted={vi.fn()}
      onExpired={vi.fn()}
      onSaved={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Ajouter un article' }));
  fireEvent.change(screen.getByLabelText('GENCOD'), { target: { value: article.gencod } });
  fireEvent.click(screen.getByRole('button', { name: 'Rechercher le produit' }));

  await screen.findByText(/Fiche préremplie/u);
  expect(container.querySelector('.article-photo')).toBeNull();
});

it('demande une confirmation puis supprime l’article de la base', async () => {
  const stocked: Article = { ...article, unitPriceCents: 345, vatRateBps: 550 };
  const api = {
    createArticle: vi.fn(),
    deleteArticle: vi.fn(() => Promise.resolve()),
    previewArticle: vi.fn(),
    updateArticle: vi.fn(),
  };
  const onDeleted = vi.fn();
  render(
    <ArticlesPage
      api={api}
      articles={[stocked]}
      onDeleted={onDeleted}
      onExpired={vi.fn()}
      onSaved={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: /Produit importé/u }));
  fireEvent.click(screen.getByRole('button', { name: 'Supprimer l’article' }));
  expect(api.deleteArticle).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Confirmer la suppression' }));
  expect((await screen.findByRole('status')).textContent).toBe(
    'Article Produit importé supprimé de la base.',
  );
  expect(api.deleteArticle).toHaveBeenCalledWith(stocked.gencod);
  expect(onDeleted).toHaveBeenCalledWith(stocked.gencod);
});

it('repart de la fiche enregistrée à chaque nouvelle modification', async () => {
  const configured: Article = { ...article, unitPriceCents: 400, vatRateBps: 550 };
  const api = {
    createArticle: vi.fn(),
    deleteArticle: vi.fn(),
    previewArticle: vi.fn(),
    updateArticle: vi.fn(
      async (_gencod: string, { expected: _shown, ...fields }: ArticlePatch) => ({
        ...configured,
        ...fields,
      }),
    ),
  };
  // Comme l'application : la liste reçoit la fiche enregistrée, qui sert à la modification suivante.
  function Page() {
    const [articles, setArticles] = useState([configured]);

    return (
      <ArticlesPage
        api={api}
        articles={articles}
        onDeleted={vi.fn()}
        onExpired={vi.fn()}
        onSaved={(saved) => {
          setArticles([saved]);
        }}
      />
    );
  }
  render(<Page />);

  for (const price of ['4,50', '5']) {
    fireEvent.click(screen.getByRole('button', { name: /Produit importé/u }));
    fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));
    fireEvent.change(screen.getByLabelText('Prix TTC (€)'), { target: { value: price } });
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer la fiche' }));
    expect((await screen.findByRole('status')).textContent).toBe('Fiche article enregistrée.');
    expect(screen.queryByRole('dialog')).toBeNull();
  }

  expect(api.updateArticle).toHaveBeenCalledTimes(2);
  // Chaque enregistrement envoie la fiche affichée, à jour du précédent : l'API refuse ainsi une
  // modification faite entre-temps par quelqu'un d'autre.
  expect(api.updateArticle.mock.calls.map(([, patch]) => patch.expected?.unitPriceCents)).toEqual([
    400, 450,
  ]);
});

it('signale dans une alerte un article déjà en base puis accepte le code suivant', async () => {
  const other: Article = { ...article, gencod: '3017620422003', name: 'Pâte à tartiner' };
  const api = {
    createArticle: vi.fn(),
    deleteArticle: vi.fn(),
    previewArticle: vi.fn().mockResolvedValue({ article: other, quantity: null }),
    updateArticle: vi.fn(),
  };
  const stop = vi.fn();
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop }], getVideoTracks: () => [] })),
    },
  });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  let visible = article.gencod;
  createBarcodeReader.mockReturnValue(() => visible);

  render(
    <ArticlesPage
      api={api}
      articles={[article]}
      onDeleted={vi.fn()}
      onExpired={vi.fn()}
      onSaved={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Ajouter un article' }));
  vi.useFakeTimers({ toFake: ['clearInterval', 'performance', 'setInterval'] });
  fireEvent.click(screen.getByRole('switch', { name: 'Caméra' }));
  await screen.findByText(/Place le QR code/u);

  await act(() => vi.advanceTimersByTimeAsync(180));
  const alert = screen.getByRole('alertdialog', { name: 'Code refusé' });
  expect(alert.textContent).toContain('L’article existe déjà dans la base : Produit importé.');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Reprendre le scan' }));
  expect(screen.queryByRole('alert')).toBeNull();

  // Rien n'est lu tant que l'alerte reste ouverte.
  visible = other.gencod;
  await act(() => vi.advanceTimersByTimeAsync(360));
  expect(api.previewArticle).not.toHaveBeenCalled();

  // Échap ne ferme que l'alerte : la fenêtre d'ajout reste ouverte derrière.
  fireEvent.keyDown(alert, { key: 'Escape' });
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(document.documentElement.classList.contains('dialog-open')).toBe(true);

  await act(() => vi.advanceTimersByTimeAsync(180));
  expect(api.previewArticle).toHaveBeenCalledWith(other.gencod);
  expect(screen.getByLabelText<HTMLInputElement>('Nom', { exact: true }).value).toBe(other.name);
  expect(stop).not.toHaveBeenCalled();
});

it('n’enregistre pas une fiche sans changement et le signale en orange', async () => {
  const configured: Article = { ...article, unitPriceCents: 400, vatRateBps: 550 };
  const api = {
    createArticle: vi.fn(),
    deleteArticle: vi.fn(),
    previewArticle: vi.fn(),
    updateArticle: vi.fn(),
  };
  const onSaved = vi.fn();
  const { container } = render(
    <ArticlesPage
      api={api}
      articles={[configured]}
      onDeleted={vi.fn()}
      onExpired={vi.fn()}
      onSaved={onSaved}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: /Produit importé/u }));
  fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));
  // Même valeur écrite autrement : ce n'est pas un changement.
  fireEvent.change(screen.getByLabelText('Prix TTC (€)'), { target: { value: '4,00' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enregistrer la fiche' }));

  expect((await screen.findByRole('status')).textContent).toBe(
    'Aucune différence avec la fiche enregistrée : rien n’a été modifié.',
  );
  expect(container.querySelector('.management-warning')).not.toBeNull();
  expect(api.updateArticle).not.toHaveBeenCalled();
  expect(onSaved).not.toHaveBeenCalled();
});

it('crée un article vendu au poids avec un prix au kilo', async () => {
  const created: Article = { ...article, soldByWeight: true, unitPriceCents: 399, vatRateBps: 550 };
  const api = {
    createArticle: vi.fn().mockResolvedValue(created),
    deleteArticle: vi.fn(),
    previewArticle: vi.fn(),
    updateArticle: vi.fn(),
  };
  render(
    <ArticlesPage
      api={api}
      articles={[]}
      onDeleted={vi.fn()}
      onExpired={vi.fn()}
      onSaved={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Ajouter un article' }));
  fireEvent.click(screen.getByRole('button', { name: 'Saisie manuelle' }));
  fireEvent.change(screen.getByLabelText('GENCOD'), { target: { value: article.gencod } });
  fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));
  for (const [label, value] of [
    ['Nom', article.name],
    ['Marque', article.brand],
    ['Catégorie', article.category],
  ] as const)
    fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));

  expect(screen.getByLabelText('Prix TTC (€)')).toBeTruthy();
  fireEvent.click(screen.getByLabelText(/Vendu au poids/u));
  fireEvent.change(screen.getByLabelText('Prix TTC (€/kg)'), { target: { value: '3,99' } });
  fireEvent.change(screen.getByLabelText('TVA (%)'), { target: { value: '5,5' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enregistrer la fiche' }));

  await screen.findByText(/ajouté à la base/u);
  expect(api.createArticle).toHaveBeenCalledWith(
    expect.objectContaining({ soldByWeight: true, unitPriceCents: 399 }),
  );
});

it('affiche la photo de chaque article dans la liste de la base', () => {
  const photo =
    'https://images.openfoodfacts.org/images/products/001/234/567/8901/front_fr.4.200.jpg';
  const other: Article = { ...article, gencod: '3017620422003', name: 'Sans photo' };
  const { container } = render(
    <ArticlesPage
      api={{
        createArticle: vi.fn(),
        deleteArticle: vi.fn(),
        previewArticle: vi.fn(),
        updateArticle: vi.fn(),
      }}
      articles={[{ ...article, imageUrl: photo }, other]}
      onDeleted={vi.fn()}
      onExpired={vi.fn()}
      onSaved={vi.fn()}
    />,
  );

  const rows = container.querySelectorAll('.management-row');
  expect(rows[0]?.querySelector('.row-photo img')?.getAttribute('src')).toBe(photo);
  expect(rows[1]?.querySelector('.row-photo img')).toBeNull();
  expect(rows[1]?.querySelector('.row-photo')?.textContent).toBe('▦');
});

/** Douchette : touches tapées très vite sur la page, puis Entrée. */
function scanWithScanner(code: string): void {
  for (const [index, key] of [...characters(code), 'Enter'].entries()) {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key });
    Object.defineProperty(event, 'timeStamp', { value: 1000 + index * 5 });
    document.body.dispatchEvent(event);
  }
}

it('ouvre un article déjà en base ou recherche un nouveau GENCOD lu à la douchette', async () => {
  const known: Article = { ...article, gencod: '3760123456789', name: 'Pommes', source: null };
  const api = {
    createArticle: vi.fn(),
    deleteArticle: vi.fn(),
    previewArticle: vi.fn().mockResolvedValue({ article, pricing: noPricing, quantity: null }),
    updateArticle: vi.fn(),
  };
  render(
    <ArticlesPage
      api={api}
      articles={[known]}
      onDeleted={vi.fn()}
      onExpired={vi.fn()}
      onSaved={vi.fn()}
    />,
  );

  scanWithScanner(known.gencod);
  expect(await screen.findByRole('heading', { name: 'Pommes' })).toBeTruthy();
  expect(api.previewArticle).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Fermer' }));
  scanWithScanner(article.gencod);
  await screen.findByText(/Fiche préremplie/u);
  expect(api.previewArticle).toHaveBeenCalledWith(article.gencod);
});

it('préremplit le prix et la TVA proposés et explique leur origine', async () => {
  const pricing: PriceSuggestion = {
    priceSamples: 7,
    unitPriceCents: 249,
    vatRateBps: 2000,
    vatReason: 'chocolat',
  };
  const api = {
    createArticle: vi.fn(),
    deleteArticle: vi.fn(),
    previewArticle: vi.fn().mockResolvedValue({
      article: { ...article, unitPriceCents: 249, vatRateBps: 2000 },
      pricing,
      quantity: null,
    }),
    updateArticle: vi.fn(),
  };

  render(
    <ArticlesPage
      api={api}
      articles={[]}
      onDeleted={vi.fn()}
      onExpired={vi.fn()}
      onSaved={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Ajouter un article' }));
  fireEvent.change(screen.getByLabelText('GENCOD'), { target: { value: article.gencod } });
  fireEvent.click(screen.getByRole('button', { name: 'Rechercher le produit' }));

  const explanation =
    'Fiche préremplie : prix médian de 7 relevés Open Prices, TVA 20,00 % (chocolat). Vérifie avant d’enregistrer.';
  await screen.findByText(explanation);
  fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));
  // L'explication reste à l'étape du prix, là où elle sert.
  expect(screen.getByText(explanation)).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>('Prix TTC (€)').value).toBe('2,49');
  expect(screen.getByLabelText<HTMLInputElement>('TVA (%)').value).toBe('20,00');
});

it('dit ce qui reste à saisir quand rien n’est proposé', () => {
  expect(pricingNotice(noPricing)).toBe(
    'Fiche préremplie : aucun prix relevé : saisis le prix, catégorie inconnue : saisis la TVA. Vérifie avant d’enregistrer.',
  );
  expect(
    pricingNotice({ ...noPricing, priceSamples: 1, unitPriceCents: 120, vatRateBps: 550 }),
  ).toBe(
    'Fiche préremplie : prix médian de 1 relevé Open Prices, TVA 5,50 % (catégorie). Vérifie avant d’enregistrer.',
  );
});
