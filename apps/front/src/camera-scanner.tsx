import circleCheck from '@iconify-icons/lucide/circle-check';
import { Icon } from '@iconify/react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { AlertDialog } from './step-dialog.js';

const scanIntervalMs = 180;
const repeatDelayMs = 900;
const toastMs = 1800;

/**
 * Suite donnée à un code lu : ce qui a été pris en compte, la raison d'un refus, ou rien quand la
 * page était occupée.
 */
export type ScanOutcome =
  | { label: string; status: 'accepted' }
  | { message: string; status: 'rejected' }
  | { status: 'skipped' };

/**
 * Lance une action de scan avec le `run` d'une page, en récupérant son message d'erreur au lieu de
 * l'afficher dans la page : la caméra le présente elle-même.
 */
export async function cameraOutcome(
  run: (work: () => Promise<void>, report: (message: string) => void) => Promise<unknown>,
  work: () => Promise<string>,
): Promise<ScanOutcome> {
  let outcome: ScanOutcome = { status: 'skipped' };

  await run(
    async () => {
      outcome = { label: await work(), status: 'accepted' };
    },
    (message) => {
      outcome = { message, status: 'rejected' };
    },
  );

  return outcome;
}

function cameraError(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError') {
      return 'Autorise la caméra dans le navigateur, puis réessaie.';
    }

    if (error.name === 'NotFoundError') return 'Aucune caméra disponible sur cet appareil.';
    if (error.name === 'NotReadableError')
      return 'Caméra indisponible. Ferme les autres applications qui l’utilisent.';
  }

  return 'Impossible de lire la caméra. Réessaie ou saisis le GENCOD.';
}

function openAudio(): AudioContext | null {
  if (typeof AudioContext === 'undefined') return null;

  try {
    const audio = new AudioContext();
    void audio.resume().catch(() => {
      // Le blocage du son par le navigateur ne doit pas bloquer le scan.
    });
    return audio;
  } catch {
    return null;
  }
}

/** Bip aigu pour un code accepté, grave pour un refus. */
function beep(audio: AudioContext, frequency: number): void {
  const tone = audio.createOscillator();
  const volume = audio.createGain();
  const now = audio.currentTime;

  tone.frequency.value = frequency;
  volume.gain.setValueAtTime(0.1, now);
  volume.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
  tone.connect(volume).connect(audio.destination);
  tone.start(now);
  tone.stop(now + 0.12);
}

export function CameraScanner({
  includeQr = false,
  onCode,
  paused,
}: Readonly<{
  includeQr?: boolean;
  onCode: (code: string) => Promise<ScanOutcome>;
  paused: boolean;
}>) {
  const [status, setStatus] = useState<'off' | 'ready' | 'starting'>('off');
  const [error, setError] = useState('');
  const [rejection, setRejection] = useState('');
  const [toast, setToast] = useState<null | { id: number; label: string }>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<AudioContext | null>(null);
  const acceptCode = useRef<null | typeof onCode>(null);
  const enabled = status !== 'off';

  useLayoutEffect(() => {
    // Rien n'est lu tant que l'alerte d'un refus attend d'être fermée.
    acceptCode.current = paused || rejection ? null : onCode;
  }, [onCode, paused, rejection]);

  useEffect(() => {
    if (!toast) return;

    const timer = setTimeout(() => {
      setToast(null);
    }, toastMs);

    return () => {
      clearTimeout(timer);
    };
  }, [toast]);

  useEffect(() => {
    const video = videoRef.current;
    if (!enabled || !video) return;

    const preview = video;
    const audio = audioRef.current;
    const lifetime = new AbortController();
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let lastCode = '';
    let lastSeen = 0;
    let pending = false;

    function stop(): void {
      lifetime.abort();
      clearInterval(timer);
      for (const track of stream?.getTracks() ?? []) track.stop();
      stream = undefined;
      preview.srcObject = null;
    }

    function fail(reason: unknown): void {
      if (lifetime.signal.aborted) return;

      stop();
      setError(cameraError(reason));
      setStatus('off');
    }

    function scan(code: null | string): void {
      if (!code) return;

      const now = performance.now();
      if (code === lastCode && now - lastSeen < repeatDelayMs) {
        lastSeen = now;
        return;
      }

      if (pending) return;
      const result = acceptCode.current?.(code);
      if (!result) return;

      lastCode = code;
      lastSeen = now;
      pending = true;

      void result
        .then((outcome) => {
          pending = false;
          if (lifetime.signal.aborted || outcome.status === 'skipped') return;

          const sound = audio?.state === 'running' ? audio : null;
          if (outcome.status === 'accepted') {
            if (sound) beep(sound, 880);
            setToast({ id: now, label: outcome.label });
          } else {
            if (sound) beep(sound, 220);
            setToast(null);
            setRejection(outcome.message);
          }
        })
        .catch(fail);
    }

    async function start(): Promise<void> {
      const camera = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } },
      });

      if (lifetime.signal.aborted) {
        for (const track of camera.getTracks()) track.stop();
        return;
      }

      stream = camera;
      for (const track of camera.getVideoTracks()) {
        track.addEventListener(
          'ended',
          () => {
            fail(new DOMException('', 'NotReadableError'));
          },
          { signal: lifetime.signal },
        );
      }

      preview.srcObject = camera;
      const [, { createBarcodeReader }] = await Promise.all([
        preview.play(),
        import('./barcode-reader.js'),
      ]);
      lifetime.signal.throwIfAborted();

      const readBarcode = createBarcodeReader(includeQr);
      setStatus('ready');

      timer = setInterval(() => {
        try {
          scan(readBarcode(preview));
        } catch (error_) {
          fail(error_);
        }
      }, scanIntervalMs);
    }

    void start().catch(fail);

    return () => {
      stop();
      if (audio) {
        void audio.close().catch(() => {
          // Le contexte peut avoir déjà été fermé par le navigateur.
        });
      }
    };
  }, [enabled, includeQr]);

  function toggle(): void {
    if (enabled) {
      setStatus('off');
      setToast(null);
      return;
    }

    if (!('mediaDevices' in navigator)) {
      setError('Caméra indisponible. Ouvre la caisse en HTTPS de confiance ou via localhost.');
      return;
    }

    audioRef.current = openAudio();
    setError('');
    setStatus('starting');
  }

  return (
    <div className="camera-scanner">
      <div className="actions">
        <button
          aria-busy={status === 'starting'}
          aria-checked={enabled}
          className="camera-switch"
          disabled={status === 'starting'}
          onClick={toggle}
          role="switch"
          type="button"
        >
          <span aria-hidden="true" className="camera-switch-track" />
          Caméra
        </button>
        {status === 'starting' && (
          <button onClick={toggle} type="button">
            Annuler
          </button>
        )}
      </div>
      {enabled && (
        <>
          <div className="camera-preview" data-square={includeQr}>
            {/* Le flux de visée est muet et ne contient aucune piste audio. */}
            <video aria-hidden="true" muted playsInline ref={videoRef} />
            {status === 'ready' && <div aria-hidden="true" className="camera-guide" />}
            <div aria-live="polite" className="camera-toast-region">
              {toast && (
                <p className="camera-toast" key={toast.id}>
                  <Icon aria-hidden="true" className="camera-toast-icon" icon={circleCheck} />
                  {toast.label}
                </p>
              )}
            </div>
          </div>
          {status === 'starting' ? (
            <p className="muted" role="status">
              Ouverture de la caméra…
            </p>
          ) : (
            <p className="muted">
              {includeQr
                ? 'Place le QR code ou le code-barres dans le cadre.'
                : 'Place un seul code-barres à l’horizontale dans le cadre.'}
            </p>
          )}
        </>
      )}
      {error && (
        <p className="camera-error" role="alert">
          {error}
        </p>
      )}
      {rejection && (
        <AlertDialog
          action="Reprendre le scan"
          message={rejection}
          onClose={() => {
            setRejection('');
          }}
          title="Code refusé"
        />
      )}
    </div>
  );
}
