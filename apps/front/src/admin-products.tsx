import type { ReactNode, SubmitEvent } from 'react';
import { useRef, useState } from 'react';

import type { Article, PriceSuggestion } from '@checkoff/contracts';
import { articleCreate, articleFields, gencod, gencodVariants } from '@checkoff/contracts';

import type { checkoutApi } from './api.js';
import { ApiError } from './api.js';
import { useBarcodeScanner } from './barcode-scanner.js';
import { cameraOutcome, CameraScanner } from './camera-scanner.js';
import { displayError, formText, ProductPhoto, tenderedCents, unitPrice } from './components.js';
import { ManagementList } from './management-list.js';
import { productCode } from './product-code.js';
import { StepDialog, StepFooter } from './step-dialog.js';

type ProductApi = Pick<
  ReturnType<typeof checkoutApi>,
  'createArticle' | 'deleteArticle' | 'previewArticle' | 'updateArticle'
>;
type Editor =
  | 'lookup'
  | 'manual'
  | null
  | { article: Article; draft?: boolean; pricing?: PriceSuggestion; quantity?: string };

const textFields = [
  { label: 'Nom', name: 'name' },
  { label: 'Marque', name: 'brand' },
  { label: 'Catégorie', name: 'category' },
] as const;

function amount(value: null | number | undefined): string {
  return value == null ? '' : (value / 100).toFixed(2).replace('.', ',');
}

interface StepContent {
  body: ReactNode;
  description?: ReactNode;
  title: string;
}

/** Saisie de la fiche gardée d'une étape à l'autre, telle que tapée. */
interface ArticleValues {
  brand: string;
  category: string;
  name: string;
  price: string;
  soldByWeight: boolean;
  vat: string;
}

function valuesOf(article?: Article): ArticleValues {
  return {
    brand: article?.brand ?? '',
    category: article?.category ?? '',
    name: article?.name ?? '',
    price: amount(article?.unitPriceCents),
    soldByWeight: article?.soldByWeight ?? false,
    vat: amount(article?.vatRateBps),
  };
}

function DescriptionFields({
  disabled,
  values,
}: Readonly<{ disabled: boolean; values: ArticleValues }>) {
  return (
    <>
      {textFields.map(({ label, name }) => (
        <label className="field" key={name}>
          {label}
          <input defaultValue={values[name]} disabled={disabled} name={name} required />
        </label>
      ))}
    </>
  );
}

function PriceFields({ disabled, values }: Readonly<{ disabled: boolean; values: ArticleValues }>) {
  const [byWeight, setByWeight] = useState(values.soldByWeight);

  return (
    <>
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
            defaultValue={values.price}
            disabled={disabled}
            inputMode="decimal"
            name="price"
            required
          />
        </label>
        <label className="field">
          TVA (%)
          <input
            defaultValue={values.vat}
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
  const [step, setStep] = useState(0);
  const [values, setValues] = useState(valuesOf);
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
  /** Ajout d'un article : une première étape choisit le produit, avant sa fiche et son prix. */
  const creating = editor !== null && (!current || selected.draft === true);
  const steps = creating ? ['Produit', 'Fiche', 'Prix'] : ['Fiche', 'Prix'];
  const descriptionStep = creating ? 1 : 0;

  function clearMessages(): void {
    setError('');
    setNotice('');
    setWarning('');
  }

  function open(next: Editor): void {
    clearMessages();
    setEditor(next);
    setStep(0);
    setValues(valuesOf(next && typeof next === 'object' ? next.article : undefined));
  }

  /** `report` reçoit le message d'erreur à la place de la fenêtre (la caméra l'affiche elle-même). */
  async function run(
    nextAction: NonNullable<typeof action>,
    work: () => Promise<unknown>,
    report: (message: string) => void = setError,
  ): Promise<boolean> {
    if (locked.current) return false;

    locked.current = true;
    setAction(nextAction);
    clearMessages();

    try {
      await work();
      return true;
    } catch (error_) {
      if (error_ instanceof ApiError && error_.status === 401) onExpired();
      else report(displayError(error_));

      return false;
    } finally {
      locked.current = false;
      setAction(null);
    }
  }

  /** Cherche le produit sur Open Food Facts et ouvre sa fiche préremplie ; renvoie son nom. */
  async function findProduct(code: null | string): Promise<string> {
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
    setEditor({
      article: preview.article,
      draft: true,
      pricing: preview.pricing,
      quantity: preview.quantity ?? undefined,
    });
    setValues(valuesOf(preview.article));
    setStep(1);
    setNotice(pricingNotice(preview.pricing));
    return preview.article.name;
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
    open('lookup');
    void run('lookup', () => findProduct(code));
  }
  useBarcodeScanner(scanned, !busy && (editor === null || editor === 'lookup'));

  /** Premier pas de l'ajout : recherche Open Food Facts, ou GENCOD de la saisie manuelle. */
  function submitCode(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    const code = gencod.safeParse(formText(new FormData(event.currentTarget), 'gencod').trim());

    if (editor === 'lookup') {
      void run('lookup', () => findProduct(code.success ? code.data : null));
      return;
    }

    clearMessages();
    if (!code.success) {
      setError('Saisis un GENCOD de 8 à 14 chiffres.');
      return;
    }

    setLookupCode(code.data);
    setStep(1);
  }

  function saveDescription(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    const form = new FormData(event.currentTarget);

    clearMessages();
    setValues({
      ...values,
      brand: formText(form, 'brand'),
      category: formText(form, 'category'),
      name: formText(form, 'name'),
    });
    setStep(descriptionStep + 1);
  }

  function readPrice(form: HTMLFormElement): ArticleValues {
    const data = new FormData(form);

    return {
      ...values,
      price: formText(data, 'price'),
      soldByWeight: data.get('soldByWeight') === 'on',
      vat: formText(data, 'vat'),
    };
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
    const typed = readPrice(event.currentTarget);
    setValues(typed);

    void run('save', async () => {
      const fields = articleFields.safeParse({
        brand: typed.brand,
        category: typed.category,
        name: typed.name,
        soldByWeight: typed.soldByWeight,
        unitPriceCents: tenderedCents(typed.price),
        vatRateBps: tenderedCents(typed.vat),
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
        setEditor(null);
        setNotice('Fiche article enregistrée.');
        return;
      }

      const input = articleCreate.safeParse({
        ...fields.data,
        gencod: current?.gencod ?? lookupCode,
        useOpenFoodFacts: selected?.draft ? true : undefined,
      });
      if (!input.success) throw new Error('Saisis un GENCOD de 8 à 14 chiffres.');

      const created = await api.createArticle(input.data);
      onSaved(created);
      // Retour à l'ajout : la caméra reste dans l'état où on l'a laissée pour enchaîner les articles.
      setLookupCode('');
      setEditor('lookup');
      setStep(0);
      setValues(valuesOf());
      setNotice(`Article ${created.name} ajouté à la base.`);
    });
  }

  const pricing = step === descriptionStep + 1 ? selected?.pricing : undefined;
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
      {/* Origine du prix et de la TVA préremplis : rappelée tant que l'étape du prix est affichée. */}
      {pricing && !notice && (
        <p className="management-notice" role="note">
          {pricingNotice(pricing)}
        </p>
      )}
      {warning && (
        <p className="management-warning" role="status">
          {warning}
        </p>
      )}
    </>
  );

  function back(): void {
    clearMessages();
    setStep(step - 1);
  }

  const backButton = (
    <button disabled={busy} onClick={back} type="button">
      Retour
    </button>
  );

  /** Mode d'ajout et caméra : montés pendant tout l'ajout pour ne pas éteindre la caméra. */
  const persistent = creating && (
    <>
      {step === 0 && (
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
      {lookingUp && (
        <div className="step-dialog-persistent" hidden={editor !== 'lookup'}>
          <CameraScanner
            includeQr
            onCode={(value) =>
              cameraOutcome(
                (work, report) => run('lookup', work, report),
                () => findProduct(productCode(value)),
              )
            }
            paused={busy || editor !== 'lookup'}
          />
        </div>
      )}
    </>
  );

  function codeStep(): StepContent {
    return {
      body: (
        <form
          className="step-dialog-form"
          key={editor === 'manual' ? 'manual' : 'lookup'}
          onSubmit={submitCode}
        >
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
          <StepFooter>
            <button aria-busy={action === 'lookup'} className="primary" disabled={busy}>
              {editor === 'lookup' ? 'Rechercher le produit' : 'Continuer'}
            </button>
          </StepFooter>
        </form>
      ),
      description:
        editor === 'lookup'
          ? 'Scanne ou saisis le GENCOD : la fiche est préremplie depuis Open Food Facts.'
          : undefined,
      title: 'Quel produit ajouter ?',
    };
  }

  function descriptionContent(): StepContent {
    return {
      body: (
        <form className="step-dialog-form" onSubmit={saveDescription}>
          {current && (
            <div className="article-details">
              {current.imageUrl && (
                <figure className="article-photo">
                  <ProductPhoto article={current} className="article-photo-frame" />
                  <figcaption className="muted">Photo : Open Food Facts (CC BY-SA)</figcaption>
                </figure>
              )}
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
            </div>
          )}
          <DescriptionFields disabled={busy} values={values} />
          <StepFooter>
            {current && !selected.draft && (
              <DeleteButton
                disabled={busy}
                onConfirm={() => {
                  remove(current);
                }}
                removing={action === 'remove'}
              />
            )}
            {creating && backButton}
            <button className="primary" disabled={busy}>
              Continuer
            </button>
          </StepFooter>
        </form>
      ),
      description: `GENCOD ${current?.gencod ?? lookupCode}`,
      title: current?.name ?? 'Nouvel article',
    };
  }

  function priceStep(): StepContent {
    return {
      body: (
        <form className="step-dialog-form" onSubmit={save}>
          <PriceFields disabled={busy} values={values} />
          <StepFooter>
            {backButton}
            <button aria-busy={action === 'save'} className="primary" disabled={busy}>
              Enregistrer la fiche
            </button>
          </StepFooter>
        </form>
      ),
      description: values.name,
      title: 'Prix et TVA',
    };
  }

  function stepContent(): StepContent {
    if (creating && step === 0) return codeStep();
    return step === descriptionStep ? descriptionContent() : priceStep();
  }

  const content = editor === null ? undefined : stepContent();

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
      {!content && messages}
      {content && (
        <StepDialog
          busy={busy}
          description={content.description}
          label={creating ? 'Ajouter un article' : 'Modifier l’article'}
          messages={messages}
          onClose={() => {
            open(null);
          }}
          persistent={persistent}
          step={step}
          steps={steps}
          title={content.title}
        >
          {content.body}
        </StepDialog>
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
      </div>
    </main>
  );
}
