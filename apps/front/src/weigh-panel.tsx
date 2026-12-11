import type { SubmitEvent } from 'react';
import { useEffect, useRef, useState } from 'react';

import type { Article, ScaleReading } from '@checkoff/contracts';
import { maxWeighedGrams } from '@checkoff/contracts';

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
 * Poste de caisse sur un Mac, seul à pouvoir servir de balance trackpad. Un iPad se présente comme
 * un Mac mais a un écran tactile : il est exclu.
 */
export function isMac(): boolean {
  const { maxTouchPoints, userAgent } = globalThis.navigator;
  // Comparé ainsi, un navigateur qui ne renseigne pas maxTouchPoints n'est pas tactile.
  if (maxTouchPoints > 1) return false;
  return /Macintosh|Mac OS X/u.test(userAgent);
}

/**
 * Poids lu en direct sur la balance trackpad du Mac pendant la pesée. Sans balance lancée, l'état
 * passe à « offline » et la lecture est retentée toutes les 3 s ; la saisie manuelle reste possible.
 */
export function useScale(api: ScaleApi, active: boolean): ScaleState {
  const [state, setState] = useState<ScaleState>({ status: 'connecting' });
  // Lue par une ref : la lecture ne redémarre que lorsque la pesée commence ou se termine.
  const source = useRef(api);
  source.current = api;

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const { signal } = controller;
    const stopped = () => signal.aborted;
    void (async () => {
      while (!stopped()) {
        try {
          await source.current.scale((reading) => {
            setState({ reading, status: 'live' });
          }, signal);
        } catch {
          // Balance arrêtée, refusée ou absente : nouvel essai dans 3 s.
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
 * différence. Le poids peut aussi être saisi à la main si la balance n'est pas lancée. Hors d'un
 * Mac, il n'y a pas de trackpad à lire : seul le poids en grammes est proposé.
 */
export function WeighPanel({
  article,
  busy,
  onCancel,
  onConfirm,
  onError,
  scale,
  trackpad,
}: Readonly<{
  article: Article & { unitPriceCents: number };
  busy: boolean;
  onCancel: () => void;
  onConfirm: (grams: number) => void;
  onError: (message: string) => void;
  scale: ScaleState;
  trackpad: boolean;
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
    const typed = formText(new FormData(event.currentTarget), 'weight');
    // Sans trackpad, le poids se saisit en grammes entiers : « 742 », pas « 0,742 ».
    const weight = trackpad || /^\s*\d+\s*$/u.test(typed) ? typedGrams(typed) : null;
    if (weight === null) {
      onError(
        trackpad
          ? `Saisis un poids entre 1 g et ${displayWeight(maxWeighedGrams)}, par exemple 742.`
          : `Saisis un poids en grammes entre 1 et ${maxWeighedGrams}, par exemple 742.`,
      );
      return;
    }
    onConfirm(weight);
  }

  let instruction =
    'Balance trackpad non lancée sur ce Mac : lance-la ou saisis le poids à la main.';
  if (!trackpad) instruction = 'Ce poste n’est pas un Mac : saisis le poids en grammes.';
  else if (scale.status === 'connecting') instruction = 'Connexion à la balance trackpad…';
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
          {trackpad ? 'Poids saisi (g, ou kg avec une virgule)' : 'Poids en grammes'}
          <input
            disabled={busy}
            inputMode={trackpad ? 'decimal' : 'numeric'}
            name="weight"
            placeholder="742"
          />
        </label>
        <button disabled={busy}>Ajouter ce poids</button>
      </form>
      <button className="quiet" disabled={busy} onClick={onCancel} type="button">
        Annuler la pesée
      </button>
    </section>
  );
}
