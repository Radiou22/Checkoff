import type { SubmitEvent } from 'react';
import { useState } from 'react';

import type {
  Article,
  BillingDetails,
  LoyaltyCard,
  LoyaltyInput,
  PricedArticle,
  Sale,
} from '@checkoff/contracts';

import type { RegisterAction } from './use-register.js';

const euros = new Intl.NumberFormat('fr-FR', { currency: 'EUR', style: 'currency' });

export const money = (value: number) => euros.format(value);

export const displayPrice = (value: number) => money(value / 100);

/** Prix affiché d'un article : au kilo pour un article vendu au poids. */
export const unitPrice = (article: { soldByWeight?: boolean; unitPriceCents: number }) =>
  displayPrice(article.unitPriceCents) + (article.soldByWeight ? ' / kg' : '');

const kilograms = new Intl.NumberFormat('fr-FR', {
  maximumFractionDigits: 3,
  minimumFractionDigits: 3,
});

/** Poids en grammes affiché en kilogrammes : 742 → « 0,742 kg ». */
export const displayWeight = (grams: number) => kilograms.format(grams / 1000) + ' kg';

export const isPriced = (article: Article): article is Article & PricedArticle =>
  article.unitPriceCents !== null && article.vatRateBps !== null;

export function tenderedCents(input: string): null | number {
  const normalized = input.trim().replace(',', '.');
  const match = /^(\d+)(?:\.(\d{0,2}))?$/.exec(normalized);
  if (!match) return null;
  const value = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(value) && value <= 1_000_000_000 ? value : null;
}

/** Lit un champ texte d'un formulaire ; un champ absent ou un fichier donne une chaîne vide. */
export function formText(data: FormData, name: string): string {
  const value = data.get(name);
  return typeof value === 'string' ? value : '';
}

export function displayError(error: unknown): string {
  return error instanceof Error && error.name !== 'TimeoutError'
    ? error.message
    : 'La caisse ne répond pas. Réessaie.';
}

function normalize(value: string): string {
  return value
    .normalize('NFD')
    .replaceAll(/\p{Diacritic}/gu, '')
    .toLowerCase();
}

export function matchingArticles(items: Article[], search: string): Article[] {
  const query = normalize(search.trim());
  return items.filter((article) =>
    normalize([article.name, article.gencod, article.brand, article.category].join(' ')).includes(
      query,
    ),
  );
}

export function ProductPhoto({
  article,
  className,
}: Readonly<{ article: Article | null; className: string }>) {
  // Le même pictogramme remplace les photos manquantes ou injoignables.
  const [broken, setBroken] = useState<string>();
  const photo = article?.imageUrl;

  return (
    <span aria-hidden="true" className={className}>
      {photo && broken !== photo ? (
        <img
          alt=""
          decoding="async"
          loading="lazy"
          onError={() => {
            setBroken(photo);
          }}
          referrerPolicy="no-referrer"
          src={photo}
        />
      ) : (
        '▦'
      )}
    </span>
  );
}

export function Catalog({
  action,
  available,
  choose,
  disabled,
  items,
  selected,
}: Readonly<{
  action?: null | RegisterAction;
  /** Stock disponible par article : un article à zéro est marqué en rupture et ne peut être ajouté. */
  available?: (gencod: string) => number | undefined;
  choose: (article: Article) => void;
  disabled: boolean;
  items: Article[];
  selected?: string;
}>) {
  const [search, setSearch] = useState('');
  const visible = matchingArticles(items, search);
  return (
    <section aria-label="Catalogue" className="panel catalog">
      <h2>Catalogue</h2>
      <label className="field search">
        <span>Rechercher un article</span>
        <input
          onChange={(event) => {
            setSearch(event.target.value);
          }}
          placeholder="Nom ou code-barres"
          type="search"
          value={search}
        />
      </label>
      <ul>
        {visible.map((article) => {
          const outOfStock = available?.(article.gencod) === 0;
          return (
            <li key={article.gencod}>
              <button
                aria-busy={action === `article:${article.gencod}`}
                aria-pressed={selected === article.gencod}
                className={outOfStock ? 'article-choice out-of-stock' : 'article-choice'}
                disabled={disabled || !isPriced(article) || outOfStock}
                onClick={() => {
                  choose(article);
                }}
                type="button"
              >
                <ProductPhoto article={article} className="product-glyph" />
                <span className="article-name">
                  {article.name}
                  {outOfStock && <small className="stock-badge">Rupture de stock</small>}
                </span>
                <strong>{isPriced(article) ? unitPrice(article) : 'À configurer'}</strong>
              </button>
            </li>
          );
        })}
      </ul>
      {visible.length === 0 && <p className="muted">Aucun article trouvé.</p>}
    </section>
  );
}

/** Croix de fermeture d'une fiche, en haut à droite de son titre. */
export function CloseButton({
  disabled,
  onClose,
}: Readonly<{ disabled: boolean; onClose: () => void }>) {
  return (
    <button
      aria-label="Fermer"
      className="editor-close"
      disabled={disabled}
      onClick={onClose}
      title="Fermer"
      type="button"
    >
      <svg aria-hidden="true" viewBox="0 0 24 24">
        <path d="M6 6l12 12M18 6L6 18" />
      </svg>
    </button>
  );
}

export function ArticleCard({ article }: Readonly<{ article: Article | null }>) {
  return (
    <section aria-label="Article sélectionné" className="panel article-card">
      <ProductPhoto article={article} className="article-visual" />
      {article ? (
        <div>
          <h2>{article.name}</h2>
          <p className="muted code">GENCOD {article.gencod}</p>
          <strong className="unit-price">
            {isPriced(article) ? unitPrice(article) : 'Prix et TVA à renseigner'}
          </strong>
        </div>
      ) : (
        <div>
          <h2>Article à scanner</h2>
          <p className="muted">Saisis un GENCOD ou choisis un article du catalogue.</p>
        </div>
      )}
    </section>
  );
}

const keyLabels: Partial<Record<string, string>> = {
  '⌫': 'Effacer le dernier chiffre',
  C: 'Vider la saisie',
};

const keys = ['1', '2', '3', '⌫', '4', '5', '6', 'C', '7', '8', '9', 'Entrée', '.', '0', '00'];

export function Keypad({
  decimal,
  disabled,
  enterBusy,
  onKey,
}: Readonly<{
  decimal: boolean;
  disabled: boolean;
  enterBusy?: boolean;
  onKey: (key: string) => void;
}>) {
  return (
    <div aria-label="Pavé numérique" className="keypad" role="group">
      {keys.map((key) => (
        <button
          aria-busy={key === 'Entrée' && enterBusy}
          aria-label={keyLabels[key]}
          className={key === 'Entrée' ? 'key enter' : 'key'}
          disabled={disabled || (key === '.' && !decimal)}
          key={key}
          onClick={() => {
            onKey(key);
          }}
          type="button"
        >
          {key}
        </button>
      ))}
    </div>
  );
}

export function Basket({
  action,
  busy,
  change,
  sale,
}: Readonly<{
  action?: null | RegisterAction;
  busy: boolean;
  change: (code: string, quantity: number) => void;
  sale: null | Sale;
}>) {
  const itemCount = sale?.totals.itemCount ?? 0;

  return (
    <section aria-label="Panier" className="panel basket">
      <div className="basket-header">
        <h2>Panier</h2>
        <span>
          {itemCount} {itemCount > 1 ? 'articles' : 'article'}
        </span>
      </div>
      {sale?.lines.length ? (
        <ul className="basket-items">
          {sale.lines.map((line) => (
            <li key={line.gencod}>
              <div>
                <strong>{line.name}</strong>
                <small>
                  {line.soldByWeight
                    ? `${displayWeight(line.quantity)} × ${unitPrice(line)}`
                    : `${displayPrice(line.unitPriceCents)} / unité`}
                </small>
              </div>
              {line.soldByWeight ? (
                <div className="quantity">
                  <button
                    aria-busy={action === `quantity:${line.gencod}:0`}
                    aria-label={'Retirer la pesée de ' + line.name}
                    disabled={busy || sale.status === 'paid'}
                    onClick={() => {
                      change(line.gencod, 0);
                    }}
                    type="button"
                  >
                    ×
                  </button>
                </div>
              ) : (
                <div className="quantity">
                  <button
                    aria-busy={action === `quantity:${line.gencod}:${line.quantity - 1}`}
                    aria-label={'Retirer un ' + line.name}
                    disabled={busy || sale.status === 'paid'}
                    onClick={() => {
                      change(line.gencod, line.quantity - 1);
                    }}
                    type="button"
                  >
                    −
                  </button>
                  <span>{line.quantity}</span>
                  <button
                    aria-busy={action === `quantity:${line.gencod}:${line.quantity + 1}`}
                    aria-label={'Ajouter un ' + line.name}
                    disabled={busy || sale.status === 'paid'}
                    onClick={() => {
                      change(line.gencod, line.quantity + 1);
                    }}
                    type="button"
                  >
                    +
                  </button>
                </div>
              )}
              <strong className="line-total">{displayPrice(line.totalCents)}</strong>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">Le panier est vide.</p>
      )}
      <div className="basket-total">
        <div>
          <span>dont TVA</span>
          <span>{displayPrice(sale?.totals.vatCents ?? 0)}</span>
        </div>
        <div>
          <strong>Total TTC</strong>
          <strong>{displayPrice(sale?.totals.totalCents ?? 0)}</strong>
        </div>
      </div>
    </section>
  );
}

export function LoginForm({
  onLogin,
}: Readonly<{
  onLogin: (username: string, password: string) => Promise<void>;
}>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;

    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      await onLogin(formText(data, 'username'), formText(data, 'password'));
    } catch (error_) {
      setError(displayError(error_));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="panel login"
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      <h1>Connexion à la caisse</h1>
      <label className="field">
        Identifiant
        <input autoComplete="username" name="username" readOnly={busy} required />
      </label>
      <label className="field">
        Mot de passe
        <input
          autoComplete="current-password"
          name="password"
          readOnly={busy}
          required
          type="password"
        />
      </label>
      {error && (
        <p className="message error" role="alert">
          {error}
        </p>
      )}
      <button aria-busy={busy} className="primary" disabled={busy}>
        Se connecter
      </button>
    </form>
  );
}

export function readLoyaltyFields(data: FormData): LoyaltyInput {
  return {
    billingAddress: formText(data, 'billingAddress').trim(),
    email: formText(data, 'email').trim(),
    firstName: formText(data, 'firstName').trim(),
    lastName: formText(data, 'lastName').trim(),
  };
}

export function LoyaltyFields({
  card,
  disabled,
}: Readonly<{ card?: LoyaltyCard; disabled: boolean }>) {
  return (
    <>
      <label className="field">
        Prénom
        <input
          defaultValue={card?.firstName ?? ''}
          disabled={disabled}
          maxLength={120}
          name="firstName"
          required
        />
      </label>
      <label className="field">
        Nom
        <input
          defaultValue={card?.lastName ?? ''}
          disabled={disabled}
          maxLength={120}
          name="lastName"
          required
        />
      </label>
      <label className="field">
        E-mail
        <input
          defaultValue={card?.email ?? ''}
          disabled={disabled}
          maxLength={254}
          name="email"
          required
          type="email"
        />
      </label>
      <label className="field">
        Adresse de facturation (facultative)
        <input
          defaultValue={card?.billingAddress ?? ''}
          disabled={disabled}
          maxLength={240}
          name="billingAddress"
        />
      </label>
    </>
  );
}

/** Les valeurs proposées viennent de la carte de fidélité ; le caissier peut les corriger. */
export function BillingForm({
  busy,
  defaults,
  disabled,
  submit,
}: Readonly<{
  busy?: boolean;
  defaults?: Partial<BillingDetails>;
  disabled: boolean;
  submit: (input: BillingDetails) => void;
}>) {
  return (
    <form
      className="inline-form"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        submit({ address: formText(form, 'address'), name: formText(form, 'name') });
      }}
    >
      <label className="field">
        Nom du client
        <input defaultValue={defaults?.name ?? ''} maxLength={120} name="name" required />
      </label>
      <label className="field">
        Adresse postale de facturation
        <input defaultValue={defaults?.address ?? ''} maxLength={240} name="address" required />
      </label>
      <button aria-busy={busy} disabled={disabled}>
        Émettre la facture
      </button>
    </form>
  );
}
