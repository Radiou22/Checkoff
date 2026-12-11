import { useEffect, useState } from 'react';

import type { DisplayView } from '@checkoff/contracts';

import { ApiError, followDisplay } from './api.js';
import { displayPrice, displayWeight } from './components.js';

/** Jeton de l'afficheur, gardé sur le téléphone pour survivre à un rechargement. */
const tokenKey = 'checkoff:display';

/** Après le paiement, le remerciement reste affiché ce temps-là, puis l'accueil revient. */
export const thanksMs = 2 * 60_000;

/**
 * Jeton lu dans le fragment de l'adresse (QR code), puis retiré de la barre d'adresse : il ne
 * reste ni dans l'historique ni dans un lien partagé.
 */
export function takeToken(): null | string {
  const fromLink = /^#(ckd_[\w-]+)$/u.exec(globalThis.location.hash)?.[1];
  try {
    if (fromLink) {
      globalThis.localStorage.setItem(tokenKey, fromLink);
      globalThis.history.replaceState(null, '', globalThis.location.pathname);
      return fromLink;
    }
    return globalThis.localStorage.getItem(tokenKey);
  } catch {
    return fromLink ?? null;
  }
}

function forgetToken(): void {
  try {
    globalThis.localStorage.removeItem(tokenKey);
  } catch {
    // Stockage indisponible : rien à oublier.
  }
}

type Screen = 'ended' | 'live' | 'missing' | 'offline';

const wait = (delay: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, delay);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

/** Suit la caisse tant que l'écran est ouvert ; reconnexion après une coupure, arrêt sur un 401. */
function useDisplay(token: null | string) {
  const [view, setView] = useState<DisplayView | null>(null);
  const [screen, setScreen] = useState<Screen>(token ? 'live' : 'missing');

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    const { signal } = controller;
    // Lu par une fonction : l'annulation peut survenir pendant chaque attente.
    const stopped = () => signal.aborted;
    void (async () => {
      let delay = 1000;
      while (!stopped()) {
        try {
          await followDisplay(
            token,
            (next) => {
              delay = 1000;
              setScreen('live');
              setView(next);
            },
            signal,
          );
        } catch (error) {
          if (stopped()) return;
          if (error instanceof ApiError && error.status === 401) {
            forgetToken();
            setScreen('ended');
            return;
          }
          setScreen('offline');
          delay = Math.min(delay * 2, 30_000);
        }
        await wait(delay, signal);
      }
    })();
    return () => {
      controller.abort();
    };
  }, [token]);

  return { screen, view };
}

/** Une vente payée depuis un moment laisse place à l'accueil. */
function useNow(paidAt: null | string | undefined): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!paidAt) return;
    const left = Date.parse(paidAt) + thanksMs - Date.now();
    if (left <= 0) return;
    const timer = setTimeout(() => {
      setNow(Date.now());
    }, left);
    return () => {
      clearTimeout(timer);
    };
  }, [paidAt]);
  return now;
}

/**
 * Afficheur client sur le téléphone du client : articles qui passent, total, puis remerciement
 * et monnaie rendue. Il ne montre rien d'autre de la caisse.
 */
export function CustomerDisplay({ token = takeToken() }: Readonly<{ token?: null | string }>) {
  const { screen, view } = useDisplay(token);
  const sale = view?.sale;
  const now = useNow(sale?.paidAt);
  const finished = sale?.paidAt ? Date.parse(sale.paidAt) + thanksMs <= now : false;
  const current =
    sale && !finished && (sale.status === 'paid' || sale.lines.length > 0) ? sale : null;

  if (screen === 'missing' || screen === 'ended') {
    return (
      <main className="customer-display idle">
        <h1>Afficheur client</h1>
        <p>
          {screen === 'ended'
            ? 'Ce téléphone n’est plus relié à la caisse. Scanne un nouveau QR code pour le relier.'
            : 'Scanne le QR code affiché à la caisse pour suivre tes achats.'}
        </p>
      </main>
    );
  }

  return (
    <main className="customer-display">
      <header>
        <h1>{view?.store ?? 'Checkoff'}</h1>
        {screen === 'offline' && (
          <p className="display-offline" role="status">
            Connexion perdue, reconnexion…
          </p>
        )}
      </header>
      {!view && <p className="muted">Connexion à la caisse…</p>}
      {view && !current && <p className="display-welcome">Bienvenue !</p>}
      {current && (
        <>
          <ol aria-label="Articles" className="display-lines">
            {current.lines.map((line) => (
              <li key={line.gencod}>
                <span className="display-name">{line.name}</span>
                <span className="muted">
                  {line.soldByWeight
                    ? `${displayWeight(line.quantity)} × ${displayPrice(line.unitPriceCents)}/kg`
                    : `${line.quantity} × ${displayPrice(line.unitPriceCents)}`}
                </span>
                <strong>{displayPrice(line.totalCents)}</strong>
              </li>
            ))}
          </ol>
          <p className="display-total">
            <span>
              Total ({current.itemCount} article{current.itemCount > 1 ? 's' : ''})
            </span>
            <strong>{displayPrice(current.totalCents)}</strong>
          </p>
          {current.status === 'paid' && (
            <p className="display-thanks" role="status">
              Merci de votre visite !
              {current.changeCents ? ` Monnaie rendue : ${displayPrice(current.changeCents)}.` : ''}
            </p>
          )}
        </>
      )}
    </main>
  );
}
