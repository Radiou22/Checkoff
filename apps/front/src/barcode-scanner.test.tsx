import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { scanBuffer, useBarcodeScanner } from './barcode-scanner.js';

/** Touches envoyées une à une, `gap` millisecondes d'écart, comme une douchette ou un humain. */
function type(
  keys: readonly string[],
  target: EventTarget,
  gap = 8,
  start = 1000,
): KeyboardEvent[] {
  return keys.map((key, index) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key });
    Object.defineProperty(event, 'timeStamp', { value: start + index * gap });
    target.dispatchEvent(event);
    return event;
  });
}

function Listener({
  enabled,
  onScan,
}: Readonly<{ enabled: boolean; onScan: (code: string) => void }>) {
  useBarcodeScanner(onScan, enabled);
  return <input aria-label="champ" />;
}

/** Caractères tapés un à un par la douchette. */
function characters(text: string): string[] {
  return [...new Intl.Segmenter().segment(text)].map(({ segment }) => segment);
}

afterEach(() => {
  cleanup();
});

describe('rafale de la douchette', () => {
  it('reconnaît un code tapé très vite et terminé par Entrée', () => {
    const buffer = scanBuffer();
    const keys = [...characters('3017620422003'), 'Enter'];
    const results = keys.map((key, index) => buffer.key(key, 100 + index * 10));
    expect(results.at(-1)).toBe('3017620422003');
    expect(results.slice(0, -1).every((result) => result === null)).toBe(true);
  });

  it('ignore une saisie humaine, un code trop court et une touche spéciale', () => {
    const slow = scanBuffer();
    expect(
      [...characters('30176204'), 'Enter'].map((key, index) => slow.key(key, index * 120)).at(-1),
    ).toBeNull();

    const short = scanBuffer();
    expect(
      [...characters('1234567'), 'Enter'].map((key, index) => short.key(key, index * 5)).at(-1),
    ).toBeNull();

    const arrow = scanBuffer();
    expect(
      [...characters('3017'), 'ArrowLeft', ...characters('620422003'), 'Enter']
        .map((key, index) => arrow.key(key, index * 5))
        .at(-1),
    ).toBe('620422003');
  });

  it('repart de zéro après une pause et garde la rafale malgré Maj', () => {
    const buffer = scanBuffer();
    buffer.key('9', 0);
    expect(
      ['Shift', ...characters('HTTPS://ID.GS1.ORG/01/03017620422003'), 'Enter']
        .map((key, index) => buffer.key(key, 500 + index * 5))
        .at(-1),
    ).toBe('HTTPS://ID.GS1.ORG/01/03017620422003');
  });
});

describe('écoute de la page', () => {
  it('transmet le scan hors d’un champ et bloque son Entrée', () => {
    const onScan = vi.fn();
    const other = vi.fn();
    globalThis.addEventListener('keydown', other);
    render(<Listener enabled onScan={onScan} />);

    const events = type([...characters('3017620422003'), 'Enter'], document.body);
    expect(onScan).toHaveBeenCalledWith('3017620422003');
    expect(events.at(-1)?.defaultPrevented).toBe(true);
    expect(other).toHaveBeenCalledTimes(13);
    globalThis.removeEventListener('keydown', other);
  });

  it('laisse un champ de saisie recevoir la douchette et ignore les raccourcis', () => {
    const onScan = vi.fn();
    const { getByLabelText } = render(<Listener enabled onScan={onScan} />);

    type([...characters('3017620422003'), 'Enter'], getByLabelText('champ'));
    const shortcut = new KeyboardEvent('keydown', { bubbles: true, ctrlKey: true, key: 'Enter' });
    document.body.dispatchEvent(shortcut);
    expect(onScan).not.toHaveBeenCalled();
  });

  it('n’écoute plus une fois désactivée', () => {
    const onScan = vi.fn();
    const { rerender } = render(<Listener enabled onScan={onScan} />);
    rerender(<Listener enabled={false} onScan={onScan} />);
    type([...characters('3017620422003'), 'Enter'], document.body);
    expect(onScan).not.toHaveBeenCalled();
  });
});
