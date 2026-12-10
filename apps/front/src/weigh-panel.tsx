import type { SubmitEvent } from 'react';
import { useEffect, useRef, useState } from 'react';

import type { Article, ScaleReading } from '@checkoff/contracts';
import { maxWeighedGrams } from '@checkoff/contracts';

import { ApiError } from './api.js';
import { displayPrice, displayWeight, formText } from './components.js';

export interface ScaleApi {
  scale: (onReading: (reading: ScaleReading) => void, signal: AbortSignal) => Promise<void>;
}

type ScaleState = { reading: ScaleReading; status: 'live' } | { status: 'connecting' | 'offline' };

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
 * Poids lu en direct sur la balance trackpad pendant la pesée. Sans balance lancée, l'état passe
 * à « offline » et la lecture est retentée toutes les 3 s ; la saisie manuelle reste possible.
 */
export function useScale(api: ScaleApi, active: boolean, onExpired: () => void): ScaleState {
  const [state, setState] = useState<ScaleState>({ status: 'connecting' });
  // Lus par des refs : la lecture ne redémarre que lorsque la pesée commence ou se termine.
  const source = useRef({ api, onExpired });
  source.current = { api, onExpired };

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const { signal } = controller;
    const stopped = () => signal.aborted;
    void (async () => {
      while (!stopped()) {
        try {
          await source.current.api.scale((reading) => {
            setState({ reading, status: 'live' });
          }, signal);
        } catch (error) {
          if (stopped()) return;
          if (error instanceof ApiError && error.status === 401) {
            source.current.onExpired();
            return;
          }
        }
        if (stopped()) return;
        setState({ status: 'offline' });
        await wait(3000, signal);
      }
    })();
    return () => {
      controller.abort();
      setState({ status: 'connecting' });
    };
  }, [active]);

  return state;
}

/** Grammes saisis à la main : « 742 » (g) ou « 0,742 » (kg, avec une virgule ou un point). */
export function typedGrams(input: string): null | number {
  const value = input.trim().replace(',', '.');
  if (!/^\d+(\.\d{1,3})?$/u.test(value)) return null;
  const grams = value.includes('.') ? Math.round(Number(value) * 1000) : Number(value);
  return grams >= 1 && grams <= maxWeighedGrams ? grams : null;
}

/**
 * Pesée en deux appuis sur Entrée, sans tare ni étalonnage : le premier relève le doigt seul (le
 * trackpad ne mesure rien sans lui), le second le doigt et l'aliment ; l'aliment pèse la
 * différence. Le poids peut aussi être saisi à la main si la balance n'est pas lancée.
 */
export function WeighPanel({
  article,
  busy,
  onCancel,
  onConfirm,
  onError,
  scale,
}: Readonly<{
  article: Article & { unitPriceCents: number };
  busy: boolean;
  onCancel: () => void;
  onConfirm: (grams: number) => void;
  onError: (message: string) => void;
  scale: ScaleState;
}>) {
  /** Poids du doigt seul, relevé au premier appui ; null tant qu'il n'est pas pesé. */
  const [finger, setFinger] = useState<null | number>(null);
  const reading = scale.status === 'live' ? scale.reading : null;
  const touching = reading?.touching === true;
  const food = reading && finger !== null ? Math.max(0, Math.round(reading.grams - finger)) : 0;
  const price = (weight: number) =>
    displayPrice(Math.round((weight * article.unitPriceCents) / 1000));

  function step(): void {
    if (!reading || !touching) {
      onError('Pose un doigt légèrement sur le trackpad, puis appuie sur Entrée.');
      return;
    }
    if (finger === null) {
      setFinger(reading.grams);
      return;
    }
    if (food < 1) {
      onError('Aucun aliment détecté : pose-le sur le trackpad en gardant le doigt posé.');
      return;
    }
    onConfirm(food);
  }

  // Entrée pèse, sauf pendant une saisie dans un champ (le formulaire manuel garde sa touche).
  const latest = useRef(step);
  latest.current = step;
  const live = reading !== null;
  useEffect(() => {
    if (busy || !live) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' || event.target instanceof HTMLInputElement) return;
      event.preventDefault();
      latest.current();
    };
    globalThis.addEventListener('keydown', onKey);
    return () => {
      globalThis.removeEventListener('keydown', onKey);
    };
  }, [busy, live]);

  function submitManual(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    const weight = typedGrams(formText(new FormData(event.currentTarget), 'weight'));
    if (weight === null) {
      onError(`Saisis un poids entre 1 g et ${displayWeight(maxWeighedGrams)}, par exemple 742.`);
      return;
    }
    onConfirm(weight);
  }

  let instruction = 'Balance trackpad non lancée : saisis le poids à la main.';
  if (scale.status === 'connecting') instruction = 'Connexion à la balance trackpad…';
  if (reading)
    instruction =
      finger === null
        ? '1. Pose un doigt légèrement sur le trackpad, puis appuie sur Entrée.'
        : '2. Garde le doigt posé, pose l’aliment sur le trackpad, puis appuie sur Entrée.';

  return (
    <section aria-label="Pesée" className="panel weigh-panel">
      <div className="management-editor-title">
        <h2>Pesée : {article.name}</h2>
      </div>
      <p className="muted">{displayPrice(article.unitPriceCents)} / kg</p>
      <div aria-live="polite" className="scale-display">
        <p>{instruction}</p>
        {finger !== null && touching && (
          <>
            <strong className="scale-weight">{displayWeight(food)}</strong>
            <span>{price(food)}</span>
          </>
        )}
      </div>
      {reading !== null && (
        <div className="weigh-actions">
          <button className="primary" disabled={busy} onClick={step} type="button">
            {finger === null ? 'Peser le doigt (Entrée)' : 'Peser l’aliment (Entrée)'}
          </button>
          {finger !== null && (
            <button
              disabled={busy}
              onClick={() => {
                setFinger(null);
              }}
              type="button"
            >
              Recommencer
            </button>
          )}
        </div>
      )}
      <form className="inline-form" onSubmit={submitManual}>
        <label className="field">
          Poids saisi (g, ou kg avec une virgule)
          <input disabled={busy} inputMode="decimal" name="weight" placeholder="742" />
        </label>
        <button disabled={busy}>Ajouter ce poids</button>
      </form>
      <button className="quiet" disabled={busy} onClick={onCancel} type="button">
        Annuler la pesée
      </button>
    </section>
  );
}
