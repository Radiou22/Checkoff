import type { MouseEvent, SubmitEvent } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';

import type {
  Article,
  BillingDetails,
  Delivery,
  DocumentType,
  PaymentInput,
  Sale,
  SaleSummary,
  User,
} from '@checkoff/contracts';
import { gencod } from '@checkoff/contracts';

import { ArticlesPage } from './admin-products.js';
import { ApiError, checkoutApi, login } from './api.js';
import { CameraScanner } from './camera-scanner.js';
import {
  ArticleCard,
  Basket,
  BillingForm,
  Catalog,
  displayError,
  displayPrice,
  formText,
  isPriced,
  Keypad,
  LoginForm,
  tenderedCents,
} from './components.js';
import { StockPage } from './stock-page.js';
import { StoreSettings } from './store-settings.js';

type Api = ReturnType<typeof checkoutApi>;

const pages = [
  { label: 'Caisse', path: '/' },
  { label: 'Base articles', path: '/articles' },
  { label: 'Stock', path: '/stock' },
  { label: 'Paramètres', path: '/parametres' },
] as const;

type Page = (typeof pages)[number]['path'];

function currentPage(): Page {
  const path = globalThis.location.pathname.replace(/\/$/u, '');
  return pages.find((page) => page.path === path)?.path ?? '/';
}

export function App() {
  const [page, setPage] = useState(currentPage);
  const [connection, setConnection] = useState<null | {
    api: Api;
    articles: Article[];
    initialSale: null | Sale;
    user: User;
  }>(null);
  const exit = useCallback(() => {
    setConnection(null);
  }, []);
  const admin = connection?.user.role === 'admin';
  const visiblePage = admin ? page : '/';

  useEffect(() => {
    function syncPage(): void {
      setPage(currentPage());
    }

    globalThis.addEventListener('popstate', syncPage);
    return () => {
      globalThis.removeEventListener('popstate', syncPage);
    };
  }, []);

  function navigate(event: MouseEvent<HTMLAnchorElement>, path: Page): void {
    if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return;

    event.preventDefault();
    if (path === page) return;

    globalThis.history.pushState(null, '', path);
    setPage(path);
  }

  function removeArticle(gencod: string): void {
    setConnection((current) =>
      current
        ? { ...current, articles: current.articles.filter((item) => item.gencod !== gencod) }
        : current,
    );
  }

  function saveArticle(article: Article): void {
    setConnection((current) => {
      if (!current) return current;

      const articles = [
        ...current.articles.filter((item) => item.gencod !== article.gencod),
        article,
      ];
      articles.sort((left, right) => left.gencod.localeCompare(right.gencod));
      return { ...current, articles };
    });
  }

  async function connect(username: string, password: string): Promise<void> {
    const session = await login(username, password);
    const api = checkoutApi(session.token);
    const [articles, recent] = await Promise.all([api.articles(), api.recent()]);
    const open = recent.items.find(
      (entry) => entry.status === 'open' && entry.cashierId === session.user.id,
    );
    const initialSale = open ? await api.find(open.id) : null;

    if (session.user.role !== 'admin' && currentPage() !== '/') {
      globalThis.history.replaceState(null, '', '/');
      setPage('/');
    }

    setConnection({ api, articles, initialSale, user: session.user });
  }

  return (
    <>
      <header className="top">
        <strong>
          <span aria-hidden="true">✓</span> Checkoff
        </strong>
        {admin && (
          <nav aria-label="Navigation principale" className="app-nav">
            {pages.map(({ label, path }) => (
              <a
                aria-current={visiblePage === path ? 'page' : undefined}
                href={path}
                key={path}
                onClick={(event) => {
                  navigate(event, path);
                }}
              >
                {label}
              </a>
            ))}
          </nav>
        )}
        <span>{connection ? 'Caisse ouverte · ' + connection.user.username : 'Caisse'}</span>
      </header>
      {connection ? (
        <>
          <Register
            active={visiblePage === '/'}
            api={connection.api}
            articles={connection.articles}
            exit={exit}
            initialSale={connection.initialSale}
            onArticle={saveArticle}
          />
          {visiblePage === '/articles' && (
            <ArticlesPage
              api={connection.api}
              articles={connection.articles}
              onDeleted={removeArticle}
              onExpired={exit}
              onSaved={saveArticle}
            />
          )}
          {visiblePage === '/stock' && <StockPage api={connection.api} onExpired={exit} />}
          {visiblePage === '/parametres' && <StoreSettings api={connection.api} onExpired={exit} />}
        </>
      ) : (
        <main>
          <LoginForm onLogin={connect} />
        </main>
      )}
    </>
  );
}

type Panel = 'history' | 'loyalty' | 'payment' | null;

function Register({
  active,
  api,
  articles,
  exit,
  initialSale,
  onArticle,
}: Readonly<{
  active: boolean;
  api: Api;
  articles: Article[];
  exit: () => void;
  initialSale: null | Sale;
  onArticle: (article: Article) => void;
}>) {
  const [sale, setSale] = useState(initialSale);
  const [selected, setSelected] = useState<Article | null>(initialSale?.lines.at(-1) ?? null);
  const [scan, setScan] = useState('');
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<'card' | 'cash'>('cash');
  const [panel, setPanel] = useState<Panel>(null);
  const [recent, setRecent] = useState<SaleSummary[]>([]);
  const [showInvoice, setShowInvoice] = useState(false);
  const [issued, setIssued] = useState(false);
  const [deliveries, setDeliveries] = useState<Partial<Record<DocumentType, Delivery>>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const locked = useRef(false);
  const entryRef = useRef<HTMLInputElement>(null);
  const paid = sale?.status === 'paid';
  // Encaissement interrompu (réponse perdue) : la vente est figée jusqu'à sa reprise à l'identique.
  const pending = paid ? null : (sale?.pendingPayment ?? null);
  const frozen = paid || pending !== null;
  const cashMode = panel === 'payment' && method === 'cash';

  async function run(action: () => Promise<void>): Promise<boolean> {
    if (locked.current) return false;
    locked.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
      return true;
    } catch (error_) {
      if (error_ instanceof ApiError && error_.status === 401) exit();
      else setError(displayError(error_));

      return false;
    } finally {
      setBusy(false);
      locked.current = false;
    }
  }

  async function ensureSale() {
    if (sale?.status === 'open') return sale;
    const next = await api.create();
    setSale(next);
    return next;
  }

  function selectArticle(article: Article, focusEntry: boolean): void {
    setSelected(article);
    setScan('');
    if (focusEntry) entryRef.current?.focus();
  }

  async function add(article: Article, focusEntry = true) {
    if (!isPriced(article))
      throw new Error('Renseigne le prix et la TVA de cet article avant de le vendre.');
    const current = await ensureSale();
    const quantity = current.lines.find((line) => line.gencod === article.gencod)?.quantity ?? 0;
    setSale(await api.line(current.id, article.gencod, quantity + 1));
    selectArticle(article, focusEntry);
  }

  async function addByCode(code: string, fromCamera = false): Promise<void> {
    if (!gencod.safeParse(code).success) {
      throw new Error('Saisis un code-barres de 8 à 14 chiffres.');
    }

    const article = await api.scanArticle(code);
    onArticle(article);

    if (!isPriced(article)) {
      selectArticle(article, !fromCamera);
      throw new Error('Renseigne le prix et la TVA de cet article dans la base articles.');
    }

    await add(article, !fromCamera);
  }

  function enter(): void {
    if (panel === 'payment') {
      pay();
      return;
    }
    void run(() => addByCode(scan.trim()));
  }

  function keypress(key: string): void {
    if (key === 'Entrée') {
      enter();
      return;
    }
    const write = cashMode ? setAmount : setScan;
    write((value) => {
      if (key === 'C') return '';
      if (key === '⌫') return value.slice(0, -1);
      if (key === '.' && /[.,]/.test(value)) return value;
      return (value + key).slice(0, cashMode ? 12 : 14);
    });
  }

  function change(code: string, quantity: number): void {
    if (!sale) return;
    void run(async () => {
      setSale(
        quantity ? await api.line(sale.id, code, quantity) : await api.removeLine(sale.id, code),
      );
    });
  }

  async function reload(id: string): Promise<void> {
    try {
      setSale(await api.find(id));
    } catch {
      // La vente affichée reste valable si la relecture échoue aussi.
    }
  }

  async function finalize(current: Sale, body: PaymentInput): Promise<void> {
    let result: Sale;
    try {
      result = await api.pay(current.id, body);
    } catch (error_) {
      // Une coupure peut laisser l'encaissement en suspens : la vente relue l'indique.
      await reload(current.id);
      throw error_;
    }
    setSale(result);
    setPanel(null);
    setNotice(
      result.payment?.changeCents
        ? 'Monnaie à rendre : ' + displayPrice(result.payment.changeCents)
        : 'Vente encaissée.',
    );
  }

  function pay(): void {
    if (!sale) return;
    void run(async () => {
      const tendered = method === 'cash' ? tenderedCents(amount) : sale.totals.totalCents;
      if (tendered === null) throw new Error('Saisis un montant valide, par exemple 10,50.');
      await finalize(sale, { method, tenderedCents: tendered });
    });
  }

  function resume(): void {
    if (!sale || !pending) return;
    void run(() => finalize(sale, pending));
  }

  function attach(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const code = formText(data, 'code').trim();
    const email = formText(data, 'email').trim();
    void run(async () => {
      const current = await ensureSale();
      if (email) await api.createCard(code, email);
      setSale(await api.link(current.id, code));
      setPanel(null);
      setNotice('Carte de fidélité associée.');
    });
  }

  function chooseSale(next: Sale): void {
    setSale(next);
    setSelected(next.lines.at(-1) ?? null);
    setPanel(null);
    setAmount('');
    setScan('');
    setShowInvoice(false);
    setIssued(false);
    setDeliveries({});
  }

  function document(type: DocumentType): void {
    if (!sale) return;
    void run(async () => {
      const url = URL.createObjectURL(await api.pdf(sale.id, type));
      const link = globalThis.document.createElement('a');
      link.href = url;
      link.download = `${type}-${sale.id}.pdf`;
      link.click();
      setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 30_000);
    });
  }

  function issue(body: BillingDetails): void {
    if (!sale) return;
    void run(async () => {
      await api.issue(sale.id, body);
      setIssued(true);
      setShowInvoice(false);
      setNotice('Facture émise.');
    });
  }

  function email(type: DocumentType): void {
    if (!sale) return;
    const pending = deliveries[type]?.status === 'pending';
    void run(async () => {
      const result = await (pending ? api.status(sale.id, type) : api.queue(sale.id, type));
      setDeliveries((previous) => ({ ...previous, [type]: result }));
      if (result.status === 'failed')
        setError(result.lastError ?? 'Le justificatif n’a pas pu être envoyé.');
      else
        setNotice(
          result.status === 'sent' ? 'Justificatif envoyé.' : 'Justificatif en attente d’envoi.',
        );
    });
  }

  return (
    <main className="register" hidden={!active}>
      <div className="workspace">
        <Catalog
          choose={(product) => void run(() => add(product))}
          disabled={busy || frozen || panel === 'payment'}
          items={articles}
          selected={selected?.gencod}
        />
        <div className="center">
          <ArticleCard article={selected} />
          <form
            className="scan-form"
            onSubmit={(event) => {
              event.preventDefault();
              enter();
            }}
          >
            <label className="field">
              {cashMode ? 'Montant reçu en espèces (€)' : 'Saisie du code-barres'}
              <input
                disabled={busy || frozen || (panel === 'payment' && !cashMode)}
                inputMode={cashMode ? 'decimal' : 'numeric'}
                onChange={(event) => {
                  (cashMode ? setAmount : setScan)(event.target.value.slice(0, 14));
                }}
                placeholder={cashMode ? '0,00' : 'Scanner ou saisir un GENCOD'}
                ref={entryRef}
                value={cashMode ? amount : scan}
              />
            </label>
          </form>
          {active && !frozen && panel !== 'payment' && (
            <CameraScanner onCode={(code) => run(() => addByCode(code, true))} paused={busy} />
          )}
          <Keypad
            decimal={cashMode}
            disabled={busy || frozen || (panel === 'payment' && !cashMode)}
            onKey={keypress}
          />
        </div>
        <Basket
          busy={busy || panel === 'payment' || pending !== null}
          change={change}
          sale={sale}
        />
      </div>
      {error && (
        <div className="message error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="message" role="status">
          {notice}
        </div>
      )}
      {pending && (
        <p className="message">
          Encaissement {pending.method === 'card' ? 'par carte' : 'en espèces'} de{' '}
          {displayPrice(pending.tenderedCents)} interrompu : reprends-le pour terminer la vente. Le
          panier ne peut plus être modifié.
        </p>
      )}
      {paid && (
        <section aria-label="Justificatifs" className="panel subpanel">
          <h2>Justificatifs</h2>
          <div className="actions">
            <button
              disabled={busy}
              onClick={() => {
                document('ticket');
              }}
            >
              Télécharger le ticket
            </button>
            <button
              disabled={busy}
              onClick={() => {
                setShowInvoice(!showInvoice);
              }}
            >
              Facture
            </button>
            <button
              disabled={busy || !sale.loyaltyCode || deliveries.ticket?.status === 'sent'}
              onClick={() => {
                email('ticket');
              }}
            >
              {deliveries.ticket?.status === 'pending'
                ? 'Vérifier l’envoi du ticket'
                : 'Envoyer le ticket'}
            </button>
            {(issued || showInvoice) && (
              <>
                <button
                  disabled={busy}
                  onClick={() => {
                    document('invoice');
                  }}
                >
                  Télécharger la facture
                </button>
                <button
                  disabled={busy || !sale.loyaltyCode || deliveries.invoice?.status === 'sent'}
                  onClick={() => {
                    email('invoice');
                  }}
                >
                  {deliveries.invoice?.status === 'pending'
                    ? 'Vérifier l’envoi de la facture'
                    : 'Envoyer la facture'}
                </button>
              </>
            )}
          </div>
          {showInvoice && !issued && <BillingForm disabled={busy} submit={issue} />}
        </section>
      )}
      {panel === 'payment' && (
        <section aria-label="Paiement" className="panel subpanel">
          <h2>Paiement</h2>
          <div className="actions">
            <button
              aria-pressed={method === 'cash'}
              disabled={busy}
              onClick={() => {
                setMethod('cash');
              }}
            >
              Espèces
            </button>
            <button
              aria-pressed={method === 'card'}
              disabled={busy}
              onClick={() => {
                setMethod('card');
              }}
            >
              Carte (simulation)
            </button>
            <button className="primary" disabled={busy} onClick={pay}>
              Valider le paiement
            </button>
            <button
              disabled={busy}
              onClick={() => {
                setPanel(null);
              }}
            >
              Retour
            </button>
          </div>
        </section>
      )}
      {panel === 'loyalty' && (
        <section aria-label="Carte de fidélité" className="panel subpanel">
          <h2>Carte de fidélité</h2>
          {sale?.loyaltyCode && <p>Carte associée : {sale.loyaltyCode}</p>}
          <form className="inline-form" onSubmit={attach}>
            <label className="field">
              Code de carte
              <input maxLength={64} name="code" pattern="[A-Za-z0-9_\u002D]+" required />
            </label>
            <label className="field">
              E-mail (nouvelle carte)
              <input maxLength={254} name="email" type="email" />
            </label>
            <button disabled={busy}>Associer la carte</button>
            {sale?.loyaltyCode && (
              <button
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    setSale(await api.link(sale.id, null));
                    setPanel(null);
                  })
                }
                type="button"
              >
                Détacher
              </button>
            )}
          </form>
        </section>
      )}
      {panel === 'history' && (
        <section aria-label="Ventes récentes" className="panel subpanel">
          <h2>Ventes récentes</h2>
          <ul className="history">
            {recent.map((record) => (
              <li key={record.id}>
                <button
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      chooseSale(await api.find(record.id));
                    })
                  }
                >
                  {new Date(record.createdAt).toLocaleString('fr-FR')} ·{' '}
                  {record.status === 'paid' ? 'Encaissée' : 'Ouverte'} ·{' '}
                  {displayPrice(record.totals.totalCents)}
                </button>
              </li>
            ))}
          </ul>
          {recent.length === 0 && <p className="muted">Aucune vente enregistrée.</p>}
        </section>
      )}
      <footer className="panel actions command-bar">
        <button
          disabled={busy || frozen || panel === 'payment'}
          onClick={() => {
            setPanel(panel === 'loyalty' ? null : 'loyalty');
          }}
        >
          Fidélité
        </button>
        <button
          disabled={busy || panel === 'payment'}
          onClick={() =>
            void run(async () => {
              chooseSale(await api.create());
            })
          }
        >
          Nouvelle vente
        </button>
        <button
          disabled={busy || panel === 'payment'}
          onClick={() =>
            void run(async () => {
              if (panel === 'history') setPanel(null);
              else {
                const recentSales = await api.recent();
                setRecent(recentSales.items);
                setPanel('history');
              }
            })
          }
        >
          Ventes récentes
        </button>
        <button
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await api.logout();
              exit();
            })
          }
        >
          Clôturer la caisse
        </button>
        {pending ? (
          <button className="primary checkout-action" disabled={busy} onClick={resume}>
            Reprendre l’encaissement
          </button>
        ) : (
          <button
            className="primary checkout-action"
            disabled={busy || paid || !sale?.lines.length}
            onClick={() => {
              setPanel('payment');
              entryRef.current?.focus();
            }}
          >
            Encaisser {displayPrice(sale?.totals.totalCents ?? 0)}
          </button>
        )}
      </footer>
    </main>
  );
}
