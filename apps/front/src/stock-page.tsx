import type { ReactNode, RefObject, SubmitEvent } from 'react';
import { useEffect, useRef, useState } from 'react';

import type { Article, Stock } from '@checkoff/contracts';
import { stockInput } from '@checkoff/contracts';

import type { checkoutApi } from './api.js';
import { ApiError } from './api.js';
import { displayError, displayWeight, formText } from './components.js';
import type { Live } from './live.js';
import { useLiveEvent } from './live.js';
import { ManagementList } from './management-list.js';
import { StepDialog, StepFooter } from './step-dialog.js';

type StockApi = Pick<
  ReturnType<typeof checkoutApi>,
  'articles' | 'inventory' | 'setStock' | 'stock'
>;

const invalidQuantity = 'Saisis une quantité entière comprise entre 0 et 1 000 000 000.';

function displayQuantity(article: Article, value: number): string {
  // Au poids, le stock est en grammes : affiché en kilogrammes.
  return article.soldByWeight ? displayWeight(value) : value.toString();
}

function displayGap(article: Article, gap: number): string {
  const sign = gap > 0 ? '+' : '';
  return sign + displayQuantity(article, gap);
}

/**
 * Correction du stock en deux étapes : la nouvelle quantité, puis sa confirmation face au stock
 * actuel. Le stock actuel suit les ventes des autres postes jusqu'à l'enregistrement.
 */
function StockDialog({
  article,
  busy,
  messages,
  onClose,
  onInvalid,
  onSave,
  quantityRef,
  saving,
  stock,
}: Readonly<{
  article: Article;
  busy: boolean;
  messages: ReactNode;
  onClose: () => void;
  onInvalid: (message: string) => void;
  onSave: (quantity: number) => void;
  quantityRef: RefObject<HTMLInputElement | null>;
  saving: boolean;
  stock: Stock;
}>) {
  const [quantity, setQuantity] = useState<number>();

  function review(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    const raw = formText(new FormData(event.currentTarget), 'quantity').trim();
    const parsed = stockInput.safeParse({ onHand: raw ? Number(raw) : Number.NaN });

    if (!parsed.success) {
      onInvalid(invalidQuantity);
      return;
    }

    setQuantity(parsed.data.onHand);
  }

  const shared = {
    busy,
    label: 'Modifier le stock',
    messages,
    onClose,
    steps: ['Quantité', 'Confirmation'],
  };

  if (quantity === undefined) {
    return (
      <StepDialog
        {...shared}
        description={`GENCOD ${article.gencod}`}
        step={0}
        title={article.name}
      >
        {/* Clé sur la quantité : une vente sur un autre poste remet le champ à jour. */}
        <form className="step-dialog-form" key={stock.onHand} onSubmit={review}>
          <label className="field">
            {article.soldByWeight ? 'Quantité en stock (g)' : 'Quantité en stock'}
            <input
              defaultValue={stock.onHand}
              disabled={busy}
              max={1_000_000_000}
              min={0}
              name="quantity"
              ref={quantityRef}
              required
              step={1}
              type="number"
            />
          </label>
          <StepFooter>
            <button className="primary" disabled={busy}>
              Continuer
            </button>
          </StepFooter>
        </form>
      </StepDialog>
    );
  }

  return (
    <StepDialog {...shared} description={article.name} step={1} title="Confirmer le stock">
      <dl className="step-dialog-summary">
        <div>
          <dt>Actuellement</dt>
          <dd>{displayQuantity(article, stock.onHand)}</dd>
        </div>
        <div>
          <dt>Nouveau</dt>
          <dd>{displayQuantity(article, quantity)}</dd>
        </div>
        <div>
          <dt>Écart</dt>
          <dd>{displayGap(article, quantity - stock.onHand)}</dd>
        </div>
      </dl>
      <StepFooter>
        <button
          disabled={busy}
          onClick={() => {
            setQuantity(undefined);
          }}
          type="button"
        >
          Retour
        </button>
        <button
          aria-busy={saving}
          className="primary"
          disabled={busy}
          onClick={() => {
            onSave(quantity);
          }}
          type="button"
        >
          Enregistrer le stock
        </button>
      </StepFooter>
    </StepDialog>
  );
}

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

  function close(): void {
    setSelected(undefined);
    setError('');
    setNotice('');
  }

  async function save(onHand: number): Promise<void> {
    if (!stock || saving || loading) return;

    setError('');
    setNotice('');
    setSaving(true);

    try {
      const current = await api
        .setStock(stock.gencod, onHand, stock.onHand)
        .catch(async (error_: unknown) => {
          if (error_ instanceof ApiError && error_.status === 409) {
            updateStock(await api.stock(stock.gencod));
          }

          throw error_;
        });
      updateStock(current);
      setSelected(undefined);
      setNotice('Stock enregistré.');
    } catch (error_) {
      if (error_ instanceof ApiError && error_.status === 401) onExpired();
      else setError(displayError(error_));
    } finally {
      setSaving(false);
    }
  }

  const messages = (
    <>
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
    </>
  );
  const editing = article !== undefined && stock !== undefined;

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
      {!editing && messages}
      {editing && (
        <StockDialog
          article={article}
          busy={loading || saving}
          key={article.gencod}
          messages={messages}
          onClose={close}
          onInvalid={(message) => {
            setNotice('');
            setError(message);
          }}
          onSave={(onHand) => void save(onHand)}
          quantityRef={quantity}
          saving={saving}
          stock={stock}
        />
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
              return onHand === undefined ? '—' : displayQuantity(item, onHand);
            }}
            measureLabel="En stock"
            selected={selected}
          />
        </div>
      )}
    </main>
  );
}
