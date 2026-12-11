import { BarcodeFormat, EncodeHintType, QRCodeWriter } from '@zxing/library';
import { useEffect, useMemo, useState } from 'react';

import type { DisplayPairing } from '@checkoff/contracts';

import type { checkoutApi } from './api.js';
import { CloseButton, displayError } from './components.js';
import type { Live } from './live.js';
import { useLiveEvent } from './live.js';

type PairingApi = Pick<ReturnType<typeof checkoutApi>, 'pairDisplay' | 'unpairDisplays'>;

/** Adresse ouverte par le téléphone : le jeton reste dans le fragment, jamais envoyé au serveur. */
export function displayUrl(token: string, origin = globalThis.location.origin): string {
  return `${origin}/afficheur#${token}`;
}

/** Modules du QR code (vrai = noir), avec la marge blanche de 4 modules de la norme. */
export function qrModules(value: string): boolean[][] {
  const hints = new Map([[EncodeHintType.MARGIN, 4]]);
  const matrix = new QRCodeWriter().encode(value, BarcodeFormat.QR_CODE, 0, 0, hints);
  return Array.from({ length: matrix.getHeight() }, (_, y) =>
    Array.from({ length: matrix.getWidth() }, (_, x) => matrix.get(x, y)),
  );
}

/** QR code de l'adresse, dessiné en SVG avec l'encodeur déjà utilisé pour la caméra. */
function QrCode({ value }: Readonly<{ value: string }>) {
  const modules = useMemo(() => qrModules(value), [value]);
  const path = modules
    .flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : '')))
    .join('');
  return (
    <svg
      aria-label="QR code d’appairage"
      className="qr-code"
      role="img"
      shapeRendering="crispEdges"
      viewBox={`0 0 ${modules.length} ${modules.length}`}
    >
      <rect fill="#fff" height="100%" width="100%" />
      <path d={path} fill="#000" />
    </svg>
  );
}

/**
 * Pop-up d'appairage de l'afficheur client : le client scanne le QR code avec son téléphone et
 * y voit passer les articles et le total de cette caisse, comme sur l'afficheur d'un magasin.
 */
export function DisplayPairingDialog({
  api,
  live,
  onClose,
}: Readonly<{ api: PairingApi; live: Live; onClose: () => void }>) {
  const [pairing, setPairing] = useState<DisplayPairing | null>(null);
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(globalThis.location.hostname);

  async function run(work: () => Promise<void>): Promise<void> {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (error_) {
      setError(displayError(error_));
    } finally {
      setBusy(false);
    }
  }

  function renew(): void {
    void run(async () => {
      setConnected(false);
      setNotice('');
      setPairing(await api.pairDisplay());
    });
  }

  function unpair(): void {
    void run(async () => {
      await api.unpairDisplays();
      setPairing(null);
      setConnected(false);
      setNotice('Téléphones dissociés de la caisse.');
    });
  }

  // Un QR code neuf à chaque ouverture : un ancien jeton n'est jamais réaffiché.
  useEffect(() => {
    let active = true;
    void api
      .pairDisplay()
      .then((created) => {
        if (active) setPairing(created);
      })
      .catch((error_: unknown) => {
        if (active) setError(displayError(error_));
      });
    return () => {
      active = false;
    };
  }, [api]);

  useLiveEvent(live, (event) => {
    if (event.type !== 'display' || event.displayId !== pairing?.id) return;
    setConnected(event.connected);
  });

  return (
    <div className="dialog-backdrop">
      <section
        aria-label="Afficheur client"
        aria-modal="true"
        className="panel dialog"
        role="dialog"
      >
        <div className="dialog-head">
          <h2>Afficheur client</h2>
          <CloseButton disabled={false} onClose={onClose} />
        </div>
        <p className="muted">
          Le client scanne ce QR code avec l’appareil photo de son téléphone : il y voit passer les
          articles et le total de cette caisse.
        </p>
        {error && (
          <p className="management-error" role="alert">
            {error}
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
        {local && (
          <p className="muted">
            La caisse est ouverte sur localhost : un téléphone ne joint pas cette adresse. Ouvre la
            caisse avec l’adresse du poste sur le réseau, ou en ligne.
          </p>
        )}
        {pairing && (
          <>
            <QrCode value={displayUrl(pairing.token)} />
            <p
              aria-live="polite"
              className={connected ? 'display-state connected' : 'display-state'}
            >
              {connected ? 'Téléphone relié à la caisse.' : 'En attente du téléphone…'}
            </p>
          </>
        )}
        <div className="actions">
          <button aria-busy={busy} disabled={busy} onClick={renew} type="button">
            Nouveau QR code
          </button>
          <button className="danger" disabled={busy} onClick={unpair} type="button">
            Dissocier les téléphones
          </button>
        </div>
      </section>
    </div>
  );
}
