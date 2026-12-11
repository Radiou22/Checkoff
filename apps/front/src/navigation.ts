import type { MouseEvent } from 'react';
import { useEffect, useState } from 'react';

import type { Permission, Role } from '@checkoff/contracts';
import { can } from '@checkoff/contracts';

/** Pages de l'application et permission qui ouvre chacune (voir rolePermissions). */
export const pages = [
  { label: 'Caisse', path: '/', permission: 'sales:sell' },
  { label: 'Ventes', path: '/ventes', permission: 'sales:read_all' },
  { label: 'Base articles', path: '/articles', permission: 'articles:write' },
  { label: 'Stock', path: '/stock', permission: 'stock:write' },
  { label: 'Cartes de fidélité', path: '/fidelite', permission: 'loyalty:manage' },
  { label: 'Comptes', path: '/comptes', permission: 'accounts:manage' },
  { label: 'Paramètres', path: '/parametres', permission: 'store:write' },
] as const satisfies readonly { label: string; path: string; permission: Permission }[];

export type Page = (typeof pages)[number]['path'];

/** Pages ouvertes à un rôle, dans l'ordre de la navigation : la première est son accueil. */
export function pagesFor(role: Role) {
  return pages.filter((page) => can(role, page.permission));
}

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

  /** Retour à une page sans entrée d'historique, par exemple l'accueil d'un rôle. */
  function reset(path: Page = '/'): void {
    globalThis.history.replaceState(null, '', path);
    setPage(path);
  }

  return { navigate, page, reset };
}
