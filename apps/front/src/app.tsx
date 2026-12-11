import { useCallback, useEffect, useState } from 'react';

import type { Article, Sale, User } from '@checkoff/contracts';
import { can } from '@checkoff/contracts';

import { AccountsPage } from './accounts.js';
import { ArticlesPage } from './admin-products.js';
import { checkoutApi, login } from './api.js';
import { LoginForm } from './components.js';
import type { Live } from './live.js';
import { createLive, follow } from './live.js';
import { LoyaltyCardsPage } from './loyalty-cards.js';
import { currentPage, pagesFor, usePage } from './navigation.js';
import { PrinterSettings } from './printer-settings.js';
import { Register } from './register.js';
import { roleDetails } from './roles.js';
import { SalesPage } from './sales-page.js';
import { StockPage } from './stock-page.js';
import { StoreSettings } from './store-settings.js';
import type { Api } from './use-register.js';

/** Application : connexion, navigation entre les pages et articles partagés entre elles. */
export function App() {
  const { navigate, page, reset } = usePage();
  const [connection, setConnection] = useState<null | {
    api: Api;
    articles: Article[];
    initialSale: null | Sale;
    live: Live;
    user: User;
  }>(null);
  /** Message affiché sur l'écran de connexion après une clôture de caisse. */
  const [farewell, setFarewell] = useState('');
  const exit = useCallback((message = '') => {
    setConnection(null);
    setFarewell(message);
  }, []);
  const api = connection?.api;
  const live = connection?.live;
  const role = connection?.user.role;
  const allowed = role ? pagesFor(role) : [];
  const seller = role !== undefined && can(role, 'sales:sell');

  // Un seul flux temps réel par session, partagé par les écrans ; coupé à la déconnexion.
  useEffect(() => {
    if (!api || !live) return;
    const controller = new AbortController();
    void follow(api.events, live, controller.signal, () => {
      exit('Ta session a pris fin : reconnecte-toi.');
    });
    return () => {
      controller.abort();
    };
  }, [api, exit, live]);
  // Une page que le rôle n'ouvre pas affiche son accueil, la première page qui lui est ouverte.
  const visiblePage = allowed.some(({ path }) => path === page) ? page : allowed[0]?.path;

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

  async function logout(current: Api): Promise<void> {
    // Même si l'API ne répond pas, l'écran de connexion revient : la session expirera seule.
    try {
      await current.logout();
    } catch {
      // Déjà fermée ou API injoignable : rien d'autre à faire que revenir à la connexion.
    }
    exit('Tu es déconnecté.');
  }

  async function connect(username: string, password: string): Promise<void> {
    const session = await login(username, password);
    const api = checkoutApi(session.token);
    const sells = can(session.user.role, 'sales:sell');
    // Seul un vendeur reprend sa vente ouverte : les autres rôles n'ont pas de caisse.
    const [articles, recent] = await Promise.all([
      api.articles(),
      sells ? api.recent() : Promise.resolve(null),
    ]);
    const open = recent?.items.find(
      (entry) => entry.status === 'open' && entry.cashierId === session.user.id,
    );
    const initialSale = open ? await api.find(open.id) : null;

    const home = pagesFor(session.user.role);
    if (!home.some(({ path }) => path === currentPage())) reset(home[0]?.path);

    setConnection({ api, articles, initialSale, live: createLive(), user: session.user });
  }

  return (
    <>
      <header className="top">
        <strong>Checkoff</strong>
        {allowed.length > 1 && (
          <nav aria-label="Navigation principale" className="app-nav">
            {allowed.map(({ label, path }) => (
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
        {connection && (
          <span className="session">
            {seller ? 'Caisse ouverte' : roleDetails[connection.user.role].label} ·{' '}
            {connection.user.username}
            {/* Un vendeur termine sa session en clôturant sa caisse, les autres ici. */}
            {!seller && (
              <button onClick={() => void logout(connection.api)} type="button">
                Se déconnecter
              </button>
            )}
          </span>
        )}
      </header>
      {connection ? (
        <>
          {seller && (
            <Register
              active={visiblePage === '/'}
              api={connection.api}
              articles={connection.articles}
              exit={exit}
              initialSale={connection.initialSale}
              live={connection.live}
              onArticle={saveArticle}
            />
          )}
          {visiblePage === '/ventes' && <SalesPage api={connection.api} onExpired={exit} />}
          {visiblePage === '/articles' && (
            <ArticlesPage
              api={connection.api}
              articles={connection.articles}
              onDeleted={removeArticle}
              onExpired={exit}
              onSaved={saveArticle}
            />
          )}
          {visiblePage === '/stock' && (
            <StockPage api={connection.api} live={connection.live} onExpired={exit} />
          )}
          {visiblePage === '/fidelite' && (
            <LoyaltyCardsPage api={connection.api} onExpired={exit} />
          )}
          {visiblePage === '/comptes' && (
            <AccountsPage
              api={connection.api}
              currentRole={connection.user.role}
              currentUserId={connection.user.id}
              onExpired={exit}
            />
          )}
          {visiblePage === '/parametres' && (
            <>
              <StoreSettings api={connection.api} onExpired={exit} />
              <PrinterSettings api={connection.api} onExpired={exit} />
            </>
          )}
        </>
      ) : (
        <main>
          {farewell && (
            <p className="message farewell" role="status">
              {farewell}
            </p>
          )}
          <LoginForm onLogin={connect} />
        </main>
      )}
    </>
  );
}
