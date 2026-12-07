import type { SubmitEvent } from 'react';
import { useState } from 'react';

import type { Article, ImportedArticle } from '@checkoff/contracts';
import { configureArticle, gencod } from '@checkoff/contracts';

import type { checkoutApi } from './api.js';
import { ApiError } from './api.js';
import { displayError, formText, isPriced, tenderedCents } from './components.js';

type ProductApi = Pick<
  ReturnType<typeof checkoutApi>,
  'configureArticle' | 'importArticle' | 'stock'
>;

function amount(value: null | number): string {
  return value === null ? '' : (value / 100).toFixed(2).replace('.', ',');
}

export function AdminProducts({
  api,
  onExpired,
  onSaved,
}: Readonly<{
  api: ProductApi;
  onExpired: () => void;
  onSaved: (article: Article) => void;
}>) {
  const [barcode, setBarcode] = useState('');
  const [result, setResult] = useState<ImportedArticle | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<void>): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await action();
    } catch (error_) {
      if (error_ instanceof ApiError && error_.status === 401) onExpired();
      else setError(displayError(error_));
    } finally {
      setBusy(false);
    }
  }

  function lookup(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    void run(async () => {
      setResult(null);
      const code = gencod.safeParse(barcode.trim());
      if (!code.success) throw new Error('Saisis un GENCOD de 8 à 14 chiffres.');
      const imported = await api.importArticle(code.data);
      setResult(imported);
      onSaved(imported.article);
      setMessage(
        isPriced(imported.article)
          ? 'Article trouvé dans le catalogue.'
          : 'Article ajouté. Renseigne son prix, sa TVA et son stock pour le vendre.',
      );
    });
  }

  function configure(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!result) return;
    const form = new FormData(event.currentTarget);
    const input = configureArticle.safeParse({
      expectedOnHand: result.onHand,
      onHand: Number(formText(form, 'stock')),
      unitPriceCents: tenderedCents(formText(form, 'price')),
      vatRateBps: tenderedCents(formText(form, 'vat')),
    });
    void run(async () => {
      if (!input.success)
        throw new Error('Vérifie le prix, le taux de TVA (de 0 à 100 %) et la quantité.');
      const article = await api
        .configureArticle(result.article.gencod, input.data)
        .catch(async (error_: unknown) => {
          if (error_ instanceof ApiError && error_.status === 409) {
            const current = await api.stock(result.article.gencod);
            setResult({ ...result, onHand: current.onHand });
          }
          throw error_;
        });
      setResult({ ...result, article, onHand: input.data.onHand });
      onSaved(article);
      setMessage('Prix, TVA et stock enregistrés.');
    });
  }

  return (
    <section aria-label="Administration du catalogue" className="panel subpanel">
      <h2>Ajouter un produit</h2>
      <form className="inline-form" onSubmit={lookup}>
        <label className="field">
          GENCOD
          <input
            disabled={busy}
            inputMode="numeric"
            maxLength={14}
            onChange={(event) => {
              setBarcode(event.target.value);
            }}
            pattern="[0-9]{8,14}"
            required
            value={barcode}
          />
        </label>
        <button className="primary" disabled={busy}>
          Importer le produit
        </button>
      </form>
      {error && (
        <p className="message error" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="message" role="status">
          {message}
        </p>
      )}
      {result && (
        <>
          <div className="product-reference">
            <h3>{result.article.name}</h3>
            <p>
              {[result.article.brand, result.article.category, result.reference?.quantity]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {result.article.source && (
              <a
                href={`https://world.openfoodfacts.org/product/${result.article.gencod}`}
                rel="noreferrer"
                target="_blank"
              >
                Fiche Open Food Facts
              </a>
            )}
          </div>
          <form className="inline-form" key={result.article.gencod} onSubmit={configure}>
            <label className="field">
              Prix TTC (€)
              <input
                defaultValue={amount(result.article.unitPriceCents)}
                disabled={busy}
                inputMode="decimal"
                name="price"
                placeholder="2,40"
                required
              />
            </label>
            <label className="field">
              TVA (%)
              <input
                defaultValue={amount(result.article.vatRateBps)}
                disabled={busy}
                inputMode="decimal"
                name="vat"
                placeholder="5,5"
                required
              />
            </label>
            <label className="field">
              Stock
              <input
                defaultValue={result.onHand}
                disabled={busy}
                key={result.onHand}
                max={1_000_000_000}
                min={0}
                name="stock"
                required
                step={1}
                type="number"
              />
            </label>
            <button disabled={busy}>Enregistrer le prix et le stock</button>
          </form>
        </>
      )}
    </section>
  );
}
