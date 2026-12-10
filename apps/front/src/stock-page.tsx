import type { SubmitEvent } from 'react';
import { useEffect, useRef, useState } from 'react';

import type { Article, Stock } from '@checkoff/contracts';
import { stockInput } from '@checkoff/contracts';

import type { checkoutApi } from './api.js';
import { ApiError } from './api.js';
import { CloseButton, displayError, displayWeight, formText } from './components.js';
import type { Live } from './live.js';
import { useLiveEvent } from './live.js';
import { ManagementList } from './management-list.js';

type StockApi = Pick<
  ReturnType<typeof checkoutApi>,
  'articles' | 'inventory' | 'setStock' | 'stock'
>;

export function StockPage({
  api,
  live,
  onExpired,
}: Readonly<{ api: StockApi; live: Live; onExpired: () => void }>) {
  const [snapshot, setSnapshot] = useState<null | { articles: Article[]; inventory: Stock[] }>(
    null,
  );
  const [selected, setSelected] = useState<string>();
  const quantity = useRef<HTMLInputElement>(null);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const stocks = new Map(snapshot?.inventory.map((row) => [row.gencod, row]));
  const article = snapshot?.articles.find((item) => item.gencod === selected);
  const stock = selected ? stocks.get(selected) : undefined;

  // Quantité sélectionnée dès l'ouverture d'un article : la nouvelle valeur se tape directement.
  useEffect(() => {
    quantity.current?.focus();
    quantity.current?.select();
  }, [selected]);

  useEffect(() => {
    let active = true;

    void Promise.all([api.articles(), api.inventory()])
      .then(([articles, inventory]) => {
        if (active) setSnapshot({ articles, inventory });
      })
      .catch((error_: unknown) => {
        if (!active) return;
        if (error_ instanceof ApiError && error_.status === 401) onExpired();
        else setError(displayError(error_));
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [api, onExpired, revision]);

  function refresh(): void {
    setError('');
    setNotice('');
    setLoading(true);
    setRevision((value) => value + 1);
  }

  function updateStock(row: Stock): void {
    setSnapshot(
      (current) =>
        current && {
          ...current,
          inventory: current.inventory.map((item) => (item.gencod === row.gencod ? row : item)),
        },
    );
  }

  // Ventes et corrections faites sur les autres postes : le stock affiché suit sans recharger.
  useLiveEvent(live, (event) => {
    if (event.type === 'stock') updateStock(event.stock);
  });

  async function save(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!stock || saving || loading) return;

    const raw = formText(new FormData(event.currentTarget), 'quantity').trim();
    const quantity = stockInput.safeParse({ onHand: raw ? Number(raw) : Number.NaN });
    setNotice('');
    if (!quantity.success) {
      setError('Saisis une quantité entière comprise entre 0 et 1 000 000 000.');
      return;
    }

    setError('');
    setSaving(true);

    try {
      const current = await api
        .setStock(stock.gencod, quantity.data.onHand, stock.onHand)
        .catch(async (error_: unknown) => {
          if (error_ instanceof ApiError && error_.status === 409) {
            updateStock(await api.stock(stock.gencod));
          }

          throw error_;
        });
      updateStock(current);
      setNotice('Stock enregistré.');
    } catch (error_) {
      if (error_ instanceof ApiError && error_.status === 401) onExpired();
      else setError(displayError(error_));
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="management" id="stock">
      <div className="management-heading">
        <h1>Stock</h1>
        <button aria-busy={loading} disabled={loading || saving} onClick={refresh} type="button">
          Actualiser le stock
        </button>
      </div>
      {loading && (
        <p className="muted" role="status">
          Chargement du stock…
        </p>
      )}
      {error && (
        <p className="management-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="management-notice" role="status">
          {notice}
        </p>
      )}
      {snapshot && (
        <div className="management-layout">
          <ManagementList
            choose={(item) => {
              setSelected(item.gencod);
              setError('');
              setNotice('');
            }}
            disabled={loading || saving}
            items={snapshot.articles.filter((item) => stocks.has(item.gencod))}
            measure={(item) => {
              const onHand = stocks.get(item.gencod)?.onHand;
              if (onHand === undefined) return '—';
              // Au poids, le stock est en grammes : affiché en kilogrammes.
              return item.soldByWeight ? displayWeight(onHand) : onHand.toString();
            }}
            measureLabel="En stock"
            selected={selected}
          />
          {article && stock && (
            <section aria-label="Modifier le stock" className="panel management-editor">
              <div className="management-editor-title">
                <h2>{article.name}</h2>
                <CloseButton
                  disabled={saving}
                  onClose={() => {
                    setSelected(undefined);
                    setError('');
                    setNotice('');
                  }}
                />
              </div>
              <p className="muted">GENCOD {article.gencod}</p>
              <form
                className="management-form"
                key={`${stock.gencod}:${stock.onHand}`}
                onSubmit={(event) => void save(event)}
              >
                <label className="field">
                  {article.soldByWeight ? 'Quantité en stock (g)' : 'Quantité en stock'}
                  <input
                    defaultValue={stock.onHand}
                    disabled={loading || saving}
                    max={1_000_000_000}
                    min={0}
                    name="quantity"
                    ref={quantity}
                    required
                    step={1}
                    type="number"
                  />
                </label>
                <button aria-busy={saving} className="primary" disabled={loading || saving}>
                  Enregistrer le stock
                </button>
              </form>
            </section>
          )}
        </div>
      )}
    </main>
  );
}
