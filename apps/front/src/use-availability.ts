import { useEffect, useRef, useState } from 'react';

import type { Stock } from '@checkoff/contracts';

import type { Live } from './live.js';
import { useLiveEvent } from './live.js';

/** Quantité disponible d'un article, ou `undefined` tant que le stock n'est pas connu. */
export type Availability = (gencod: string) => number | undefined;

/**
 * Stock disponible des articles, chargé à l'ouverture de la caisse puis tenu à jour par les
 * annonces en direct (ventes des autres caisses, corrections). Un article absent du stock chargé a
 * été créé depuis : il démarre à zéro.
 */
export function useAvailability(inventory: () => Promise<Stock[]>, live: Live): Availability {
  const [loaded, setLoaded] = useState(false);
  const [available, setAvailable] = useState<ReadonlyMap<string, number>>(new Map());
  /** Articles annoncés en direct : leur quantité est plus récente que celle du chargement. */
  const announced = useRef(new Set<string>());

  useLiveEvent(live, (event) => {
    if (event.type !== 'stock') return;
    const { available: quantity, gencod } = event.stock;
    announced.current.add(gencod);
    setAvailable((previous) => new Map(previous).set(gencod, quantity));
  });

  useEffect(() => {
    let cancelled = false;
    inventory()
      .then((items) => {
        if (cancelled) return;
        setAvailable((previous) => {
          const next = new Map(previous);
          for (const { available: quantity, gencod } of items) {
            if (!announced.current.has(gencod)) next.set(gencod, quantity);
          }
          return next;
        });
        setLoaded(true);
      })
      .catch(() => {
        // Sans stock connu, le catalogue n'affiche pas de rupture : l'encaissement la contrôle encore.
      });
    return () => {
      cancelled = true;
    };
  }, [inventory]);

  return (gencod) => available.get(gencod) ?? (loaded ? 0 : undefined);
}
