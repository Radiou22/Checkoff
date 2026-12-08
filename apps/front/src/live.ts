import { useEffect, useRef } from 'react';

import type { LiveEvent } from '@checkoff/contracts';

import { ApiError } from './api.js';

export type LiveListener = (event: LiveEvent) => void;

/** Diffusion des évènements temps réel aux écrans ouverts : un seul flux SSE par session. */
export interface Live {
  emit: LiveListener;
  subscribe: (listener: LiveListener) => () => void;
}

export function createLive(): Live {
  const listeners = new Set<LiveListener>();
  return {
    emit: (event) => {
      for (const listener of listeners) listener(event);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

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

/**
 * Garde le flux ouvert : reconnexion après une coupure (redémarrage d'un réplica, réseau), avec
 * un délai qui double à chaque échec jusqu'à 30 s. Un refus 401 signifie que la session a pris fin.
 */
export async function follow(
  open: (onEvent: LiveListener, signal: AbortSignal) => Promise<void>,
  live: Live,
  signal: AbortSignal,
  onExpired: () => void,
): Promise<void> {
  // Lu par une fonction : l'annulation peut survenir pendant chaque attente.
  const stopped = () => signal.aborted;
  let delay = 1000;
  while (!stopped()) {
    try {
      await open(live.emit, signal);
      delay = 1000;
    } catch (error) {
      if (stopped()) return;
      if (error instanceof ApiError && error.status === 401) {
        onExpired();
        return;
      }
      delay = Math.min(delay * 2, 30_000);
    }
    await wait(delay, signal);
  }
}

/** Abonne un écran aux évènements temps réel tant qu'il est affiché. */
export function useLiveEvent(live: Live, listener: LiveListener): void {
  const latest = useRef(listener);
  useEffect(() => {
    latest.current = listener;
  });
  useEffect(
    () =>
      live.subscribe((event) => {
        latest.current(event);
      }),
    [live],
  );
}
