import type { MouseEvent } from 'react';
import { useEffect, useState } from 'react';

export const pages = [
  { label: 'Caisse', path: '/' },
  { label: 'Base articles', path: '/articles' },
  { label: 'Stock', path: '/stock' },
  { label: 'Cartes de fidélité', path: '/fidelite' },
  { label: 'Comptes', path: '/comptes' },
  { label: 'Paramètres', path: '/parametres' },
] as const;

export type Page = (typeof pages)[number]['path'];

export function currentPage(): Page {
  const path = globalThis.location.pathname.replace(/\/$/u, '');
  return pages.find((page) => page.path === path)?.path ?? '/';
}

/**
 * Page affichée, synchronisée avec l'historique du navigateur (liens, retour arrière) sans
 * recharger l'application. Un clic modifié (nouvel onglet, etc.) garde le comportement natif.
 */
export function usePage() {
  const [page, setPage] = useState(currentPage);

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

  /** Retour à la caisse sans entrée d'historique, par exemple pour un caissier. */
  function reset(): void {
    globalThis.history.replaceState(null, '', '/');
    setPage('/');
  }

  return { navigate, page, reset };
}
