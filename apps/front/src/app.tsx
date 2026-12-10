import { useCallback, useEffect, useState } from 'react';

import type { Article, Sale, User } from '@checkoff/contracts';

import { AccountsPage } from './accounts.js';
import { ArticlesPage } from './admin-products.js';
import { checkoutApi, login } from './api.js';
import { LoginForm } from './components.js';
import type { Live } from './live.js';
import { createLive, follow } from './live.js';
import { LoyaltyCardsPage } from './loyalty-cards.js';
import { currentPage, pages, usePage } from './navigation.js';
import { Register } from './register.js';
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
  const admin = connection?.user.role === 'admin';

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
  const visiblePage = admin ? page : '/';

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

    if (session.user.role !== 'admin' && currentPage() !== '/') reset();

    setConnection({ api, articles, initialSale, live: createLive(), user: session.user });
  }

  return (
    <>
      <header className="top">
        <strong>Checkoff</strong>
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
        {connection && <span>Caisse ouverte · {connection.user.username}</span>}
      </header>
      {connection ? (
        <>
          <Register
            active={visiblePage === '/'}
            api={connection.api}
            articles={connection.articles}
            exit={exit}
            initialSale={connection.initialSale}
            live={connection.live}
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
          {visiblePage === '/stock' && (
            <StockPage api={connection.api} live={connection.live} onExpired={exit} />
          )}
          {visiblePage === '/fidelite' && (
            <LoyaltyCardsPage api={connection.api} onExpired={exit} />
          )}
          {visiblePage === '/comptes' && (
            <AccountsPage
              api={connection.api}
              currentUserId={connection.user.id}
              onExpired={exit}
            />
          )}
          {visiblePage === '/parametres' && <StoreSettings api={connection.api} onExpired={exit} />}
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
