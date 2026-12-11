import { useEffect, useRef } from 'react';

/**
 * Douchette USB : elle se présente comme un clavier, tape le code très vite puis appuie sur
 * Entrée. Une saisie humaine laisse bien plus de 50 ms entre deux touches ; une douchette, moins
 * de 20 ms. Seule une rafale d'au moins 8 caractères (le plus court des GENCOD) suivie d'Entrée
 * compte comme un scan.
 */
export const maxKeyGapMs = 50;

export const minScanLength = 8;

export interface ScanBuffer {
  /** Touche lue : renvoie le code scanné sur l'Entrée qui termine une rafale, sinon `null`. */
  key: (key: string, at: number) => null | string;
}

export function scanBuffer(): ScanBuffer {
  let typed = '';
  let last = Number.NEGATIVE_INFINITY;
  return {
    key(key, at) {
      // Maj accompagne les majuscules d'un lien GS1 lu sur un QR code : elle ne coupe pas la rafale.
      if (key === 'Shift') return null;
      const burst = at - last <= maxKeyGapMs;
      last = at;
      if (key === 'Enter') {
        const code = burst && typed.length >= minScanLength ? typed : null;
        typed = '';
        return code;
      }
      if (key.length !== 1) {
        typed = '';
        return null;
      }
      typed = burst ? typed + key : key;
      return null;
    },
  };
}

function editable(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

/**
 * Écoute la douchette sur toute la page, quel que soit l'élément actif. Dans un champ de saisie,
 * la douchette tape dans le champ et Entrée valide son formulaire, comme au clavier : l'écoute ne
 * s'en mêle pas. Ailleurs, le scan reconnu est transmis à `onScan` et son Entrée ne déclenche
 * rien d'autre (pesée, bouton actif).
 */
export function useBarcodeScanner(onScan: (code: string) => void, enabled: boolean): void {
  const latest = useRef(onScan);
  latest.current = onScan;

  useEffect(() => {
    if (!enabled) return;
    const buffer = scanBuffer();
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || editable(event.target)) return;
      const code = buffer.key(event.key, event.timeStamp);
      if (code === null) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      latest.current(code);
    };
    globalThis.addEventListener('keydown', onKey, { capture: true });
    return () => {
      globalThis.removeEventListener('keydown', onKey, { capture: true });
    };
  }, [enabled]);
}
