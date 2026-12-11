import type { SubmitEvent } from 'react';
import { useRef, useState } from 'react';

import type { Article, PriceSuggestion } from '@checkoff/contracts';
import { articleCreate, articleFields, gencod, gencodVariants } from '@checkoff/contracts';

import type { checkoutApi } from './api.js';
import { ApiError } from './api.js';
import { useBarcodeScanner } from './barcode-scanner.js';
import { CameraScanner } from './camera-scanner.js';
import {
  CloseButton,
  displayError,
  formText,
  ProductPhoto,
  tenderedCents,
  unitPrice,
} from './components.js';
import { ManagementList } from './management-list.js';
import { productCode } from './product-code.js';

type ProductApi = Pick<
  ReturnType<typeof checkoutApi>,
  'createArticle' | 'deleteArticle' | 'previewArticle' | 'updateArticle'
>;
type Editor = 'lookup' | 'manual' | null | { article: Article; draft?: boolean; quantity?: string };

const textFields = [
  { label: 'Nom', name: 'name' },
  { label: 'Marque', name: 'brand' },
  { label: 'Catégorie', name: 'category' },
] as const;

function amount(value: null | number | undefined): string {
  return value == null ? '' : (value / 100).toFixed(2).replace('.', ',');
}

function ArticleFields({ article, disabled }: Readonly<{ article?: Article; disabled: boolean }>) {
  const [byWeight, setByWeight] = useState(article?.soldByWeight ?? false);
  return (
    <>
      {textFields.map(({ label, name }) => (
        <label className="field" key={name}>
          {label}
          <input defaultValue={article?.[name]} disabled={disabled} name={name} required />
        </label>
      ))}
      <label className="check-field">
        <input
          checked={byWeight}
          disabled={disabled}
          name="soldByWeight"
          onChange={(event) => {
            setByWeight(event.target.checked);
          }}
          type="checkbox"
        />
        Vendu au poids (prix au kilo, stock en grammes)
      </label>
      <div className="management-field-pair">
        <label className="field">
          {byWeight ? 'Prix TTC (€/kg)' : 'Prix TTC (€)'}
          <input
            defaultValue={amount(article?.unitPriceCents)}
            disabled={disabled}
            inputMode="decimal"
            name="price"
            required
          />
        </label>
        <label className="field">
          TVA (%)
          <input
            defaultValue={amount(article?.vatRateBps)}
            disabled={disabled}
            inputMode="decimal"
            name="vat"
            required
          />
        </label>
      </div>
    </>
  );
}

/** Explique d'où viennent le prix et la TVA préremplis, et ce qui reste à saisir. */
export function pricingNotice({
  priceSamples,
  unitPriceCents,
  vatRateBps,
  vatReason,
}: PriceSuggestion): string {
  const samples = priceSamples > 1 ? `${priceSamples} relevés` : `${priceSamples} relevé`;
  const parts = [
    unitPriceCents === null
      ? 'aucun prix relevé : saisis le prix'
      : `prix médian de ${samples} Open Prices`,
    vatRateBps === null
      ? 'catégorie inconnue : saisis la TVA'
      : `TVA ${amount(vatRateBps)} % (${vatReason ?? 'catégorie'})`,
  ];
  return `Fiche préremplie : ${parts.join(', ')}. Vérifie avant d’enregistrer.`;
}

/** Premier clic : demande de confirmation ; second clic : suppression de l'article et de son stock. */
function DeleteButton({
  disabled,
  onConfirm,
  removing,
}: Readonly<{ disabled: boolean; onConfirm: () => void; removing: boolean }>) {
  const [confirming, setConfirming] = useState(false);
  return (
    <button
      aria-busy={removing}
      className="danger"
      disabled={disabled}
      onClick={() => {
        if (confirming) onConfirm();
        else setConfirming(true);
      }}
      type="button"
    >
      {confirming ? 'Confirmer la suppression' : 'Supprimer l’article'}
    </button>
  );
}

export function ArticlesPage({
  api,
  articles,
  onDeleted,
  onExpired,
  onSaved,
}: Readonly<{
  api: ProductApi;
  articles: Article[];
  onDeleted: (gencod: string) => void;
  onExpired: () => void;
  onSaved: (article: Article) => void;
}>) {
  const [editor, setEditor] = useState<Editor>(null);
  const [lookupCode, setLookupCode] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  /** Avertissement en orange : enregistrement sans aucun changement. */
  const [warning, setWarning] = useState('');
  const [action, setAction] = useState<'lookup' | 'remove' | 'save' | null>(null);
  const busy = action !== null;
  const locked = useRef(false);
  const selected = editor && typeof editor === 'object' ? editor : undefined;
  const current = selected?.article;
  /** Ajout par Open Food Facts, de la recherche à l'enregistrement de la fiche préremplie. */
  const lookingUp = editor === 'lookup' || selected?.draft === true;

  function open(next: Editor): void {
    setError('');
    setNotice('');
    setWarning('');
    setEditor(next);
  }

  async function run(
    nextAction: NonNullable<typeof action>,
    work: () => Promise<void>,
  ): Promise<boolean> {
    if (locked.current) return false;

    locked.current = true;
    setAction(nextAction);
    setError('');
    setNotice('');
    setWarning('');

    try {
      await work();
      return true;
    } catch (error_) {
      if (error_ instanceof ApiError && error_.status === 401) onExpired();
      else setError(displayError(error_));

      return false;
    } finally {
      locked.current = false;
      setAction(null);
    }
  }

  function lookup(code: null | string): Promise<boolean> {
    return run('lookup', async () => {
      if (!code) throw new Error('Ce code ne contient pas de GENCOD de 8 à 14 chiffres.');

      setLookupCode(code);
      const [, alternate] = gencodVariants(code);
      const existing =
        articles.find((item) => item.gencod === code) ??
        articles.find((item) => item.gencod === alternate);
      // On reste sur l'ajout pour scanner aussitôt un autre article.
      if (existing) {
        setLookupCode('');
        throw new Error(`L’article existe déjà dans la base : ${existing.name}.`);
      }

      const preview = await api.previewArticle(code);
      setEditor({ article: preview.article, draft: true, quantity: preview.quantity ?? undefined });
      setNotice(pricingNotice(preview.pricing));
    });
  }

  /**
   * Douchette hors d'un champ, sur la liste ou l'ajout Open Food Facts : un article déjà en base
   * s'ouvre, un nouveau GENCOD lance la recherche. Une fiche en cours de saisie n'est jamais
   * remplacée par un scan.
   */
  function scanned(value: string): void {
    const code = productCode(value);
    const [, alternate] = code ? gencodVariants(code) : [];
    const existing = code
      ? (articles.find((item) => item.gencod === code) ??
        articles.find((item) => item.gencod === alternate))
      : undefined;
    if (existing) {
      open({ article: existing });
      return;
    }
    setEditor('lookup');
    void lookup(code);
  }
  useBarcodeScanner(scanned, !busy && (editor === null || editor === 'lookup'));

  function submitLookup(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    const code = gencod.safeParse(lookupCode.trim());
    void lookup(code.success ? code.data : null);
  }

  function remove(article: Article): void {
    void run('remove', async () => {
      await api.deleteArticle(article.gencod);
      onDeleted(article.gencod);
      open(null);
      setNotice(`Article ${article.name} supprimé de la base.`);
    });
  }

  function save(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    const form = new FormData(event.currentTarget);

    void run('save', async () => {
      const fields = articleFields.safeParse({
        brand: formText(form, 'brand'),
        category: formText(form, 'category'),
        name: formText(form, 'name'),
        soldByWeight: form.get('soldByWeight') === 'on',
        unitPriceCents: tenderedCents(formText(form, 'price')),
        vatRateBps: tenderedCents(formText(form, 'vat')),
      });

      if (!fields.success)
        throw new Error('Vérifie le nom, la marque, la catégorie, le prix et la TVA.');

      if (current && !selected.draft) {
        const unchanged = (Object.keys(fields.data) as (keyof typeof fields.data)[]).every((key) =>
          key === 'soldByWeight'
            ? fields.data.soldByWeight === (current.soldByWeight ?? false)
            : fields.data[key] === current[key],
        );
        if (unchanged) {
          setWarning('Aucune différence avec la fiche enregistrée : rien n’a été modifié.');
          return;
        }
        // La fiche affichée part avec la modification : si quelqu'un l'a changée entre-temps,
        // l'API refuse (409 article_changed) au lieu d'écraser son travail.
        const updated = await api.updateArticle(current.gencod, {
          ...fields.data,
          expected: {
            brand: current.brand,
            category: current.category,
            name: current.name,
            soldByWeight: current.soldByWeight ?? false,
            unitPriceCents: current.unitPriceCents,
            vatRateBps: current.vatRateBps,
          },
        });
        onSaved(updated);
        setEditor({ article: updated, quantity: selected.quantity });
        setNotice('Fiche article enregistrée.');
        return;
      }

      const input = articleCreate.safeParse({
        ...fields.data,
        gencod: current?.gencod ?? formText(form, 'gencod').trim(),
        useOpenFoodFacts: selected?.draft ? true : undefined,
      });
      if (!input.success) throw new Error('Saisis un GENCOD de 8 à 14 chiffres.');

      const created = await api.createArticle(input.data);
      onSaved(created);
      // Retour à l'ajout : la caméra reste dans l'état où on l'a laissée pour enchaîner les articles.
      setLookupCode('');
      setEditor('lookup');
      setNotice(`Article ${created.name} ajouté à la base.`);
    });
  }

  return (
    <main className="management" id="articles">
      <div className="management-heading">
        <h1>Base articles</h1>
        <button
          className="primary"
          disabled={busy}
          onClick={() => {
            setLookupCode('');
            open('lookup');
          }}
          type="button"
        >
          Ajouter un article
        </button>
      </div>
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
      {warning && (
        <p className="management-warning" role="status">
          {warning}
        </p>
      )}
      <div className="management-layout">
        <ManagementList
          choose={(article) => {
            open({ article });
          }}
          disabled={busy}
          items={articles}
          measure={(article) =>
            article.unitPriceCents === null
              ? 'À renseigner'
              : unitPrice({ ...article, unitPriceCents: article.unitPriceCents })
          }
          measureLabel="Prix TTC"
          photos
          selected={selected?.draft ? undefined : current?.gencod}
        />
        {editor && (
          <section
            aria-label={current && !selected.draft ? 'Modifier l’article' : 'Ajouter un article'}
            className="panel management-editor"
          >
            <div className="management-editor-title">
              <h2>{current?.name ?? 'Nouvel article'}</h2>
              <CloseButton
                disabled={busy}
                onClose={() => {
                  open(null);
                }}
              />
            </div>
            {current ? (
              <>
                {current.imageUrl && (
                  <figure className="article-photo">
                    <ProductPhoto article={current} className="article-photo-frame" />
                    <figcaption className="muted">Photo : Open Food Facts (CC BY-SA)</figcaption>
                  </figure>
                )}
                <p className="muted">GENCOD {current.gencod}</p>
                {selected.quantity && <p className="muted">{selected.quantity}</p>}
                {current.source && (
                  <a
                    className="article-source"
                    href={`https://world.openfoodfacts.org/product/${current.gencod}`}
                    rel="noreferrer"
                    target="_blank"
                  >
                    Fiche Open Food Facts
                  </a>
                )}
              </>
            ) : (
              <div aria-label="Mode d’ajout" className="segmented" role="group">
                <button
                  aria-pressed={editor === 'lookup'}
                  disabled={busy}
                  onClick={() => {
                    open('lookup');
                  }}
                  type="button"
                >
                  Open Food Facts
                </button>
                <button
                  aria-pressed={editor === 'manual'}
                  disabled={busy}
                  onClick={() => {
                    open('manual');
                  }}
                  type="button"
                >
                  Saisie manuelle
                </button>
              </div>
            )}
            {/* Montée pendant tout l'ajout et seulement masquée sur la fiche préremplie : la caméra
                reste allumée jusqu'au retour à l'ajout suivant. */}
            {lookingUp && (
              <div hidden={editor !== 'lookup'}>
                <CameraScanner
                  includeQr
                  onCode={(value) => lookup(productCode(value))}
                  paused={busy || editor !== 'lookup'}
                />
              </div>
            )}
            <form
              className="management-form"
              key={current?.gencod ?? (typeof editor === 'string' ? editor : undefined)}
              onSubmit={editor === 'lookup' ? submitLookup : save}
            >
              {!current && (
                <label className="field">
                  GENCOD
                  <input
                    defaultValue={editor === 'manual' ? lookupCode : undefined}
                    disabled={busy}
                    inputMode="numeric"
                    maxLength={14}
                    name="gencod"
                    onChange={
                      editor === 'lookup'
                        ? (event) => {
                            setLookupCode(event.target.value);
                          }
                        : undefined
                    }
                    pattern="[0-9]{8,14}"
                    required
                    value={editor === 'lookup' ? lookupCode : undefined}
                  />
                </label>
              )}
              {editor !== 'lookup' && <ArticleFields article={current} disabled={busy} />}
              <button
                aria-busy={action === 'save' || action === 'lookup'}
                className="primary"
                disabled={busy}
              >
                {editor === 'lookup' ? 'Rechercher le produit' : 'Enregistrer la fiche'}
              </button>
            </form>
            {current && !selected.draft && (
              <DeleteButton
                disabled={busy}
                // Préfixe distinct de la clé du formulaire : deux frères de même clé font dupliquer
                // le formulaire par React à chaque enregistrement.
                key={`delete:${current.gencod}`}
                onConfirm={() => {
                  remove(current);
                }}
                removing={action === 'remove'}
              />
            )}
          </section>
        )}
      </div>
    </main>
  );
}
