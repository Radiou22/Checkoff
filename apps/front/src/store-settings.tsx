import type { ChangeEvent, SubmitEvent } from 'react';
import { useEffect, useRef, useState } from 'react';

import type { StoreProfile } from '@checkoff/contracts';
import { storeLogoMaxBytes, storeUpdate } from '@checkoff/contracts';

import type { checkoutApi } from './api.js';
import { ApiError } from './api.js';
import { displayError } from './components.js';

type StoreApi = Pick<ReturnType<typeof checkoutApi>, 'store' | 'updateStore'>;
interface Logo {
  data: string;
  mime: string;
}

function readLogo(file: File): Promise<Logo> {
  if (!['image/jpeg', 'image/png'].includes(file.type) || file.size > storeLogoMaxBytes) {
    return Promise.reject(new Error('Choisis une image PNG ou JPEG de 256 Kio maximum.'));
  }

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('loadend', () => {
      const data = typeof reader.result === 'string' ? reader.result.split(',')[1] : undefined;
      if (data) resolve({ data, mime: file.type });
      else reject(new Error('Impossible de lire ce logo.'));
    });
    reader.readAsDataURL(file);
  });
}

export function StoreSettings({
  api,
  onExpired,
}: Readonly<{ api: StoreApi; onExpired: () => void }>) {
  const [profile, setProfile] = useState<null | StoreProfile>(null);
  const [logoChange, setLogoChange] = useState<Logo | null>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [attempt, setAttempt] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);

  const logo =
    logoChange === undefined && profile?.logo
      ? { data: profile.logo, mime: 'image/png' }
      : logoChange;

  useEffect(() => {
    let active = true;

    void api
      .store()
      .then((current) => {
        if (active) setProfile(current);
      })
      .catch((error_: unknown) => {
        if (!active) return;
        if (error_ instanceof ApiError && error_.status === 401) onExpired();
        else setError(displayError(error_));
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [api, attempt, onExpired]);

  function edit(field: 'address' | 'name' | 'taxId', value: string): void {
    setNotice('');
    setProfile((current) => current && { ...current, [field]: value });
  }

  async function pickLogo(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file || busy) return;

    setBusy(true);
    setNotice('');
    setError('');

    try {
      setLogoChange(await readLogo(file));
    } catch (error_) {
      setError(displayError(error_));
    } finally {
      setBusy(false);
    }
  }

  async function save(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!profile || busy) return;

    setNotice('');
    const input = storeUpdate.safeParse({
      ...profile,
      logo: logoChange === null ? null : logoChange?.data,
    });
    if (!input.success) {
      setError('Vérifie le nom, l’adresse, l’identifiant fiscal et le logo du magasin.');
      return;
    }

    setError('');
    setBusy(true);

    try {
      setProfile(await api.updateStore(input.data));
      setLogoChange(undefined);
      setNotice('Fiche magasin enregistrée.');
    } catch (error_) {
      if (error_ instanceof ApiError && error_.status === 401) onExpired();
      else setError(displayError(error_));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="management" id="parametres">
      <div className="management-heading">
        <h1>Paramètres</h1>
      </div>
      {loading && (
        <p className="muted" role="status">
          Chargement de la fiche magasin…
        </p>
      )}
      {error && (
        <p className="management-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="management-notice" role="status">
          {notice}
        </p>
      )}
      {!profile && (!loading || attempt > 0) && (
        <button
          aria-busy={loading}
          className="store-retry"
          disabled={loading}
          onClick={() => {
            setError('');
            setLoading(true);
            setAttempt((value) => value + 1);
          }}
          type="button"
        >
          Réessayer
        </button>
      )}
      {profile && (
        <div className="store-layout">
          <section aria-labelledby="store-heading" className="panel management-editor">
            <h2 id="store-heading">Fiche magasin</h2>
            <form className="management-form" onSubmit={(event) => void save(event)}>
              <label className="field">
                Nom du magasin
                <input
                  disabled={busy}
                  maxLength={120}
                  onChange={(event) => {
                    edit('name', event.target.value);
                  }}
                  required
                  value={profile.name}
                />
              </label>
              <label className="field">
                Adresse du magasin
                <textarea
                  disabled={busy}
                  maxLength={320}
                  onChange={(event) => {
                    edit('address', event.target.value);
                  }}
                  rows={3}
                  value={profile.address}
                />
              </label>
              <label className="field">
                Identifiant fiscal
                <input
                  disabled={busy}
                  maxLength={80}
                  onChange={(event) => {
                    edit('taxId', event.target.value);
                  }}
                  value={profile.taxId}
                />
              </label>
              <div className="store-logo-fields">
                <p className="field">Logo du ticket</p>
                <p className="muted" id="store-logo-formats">
                  PNG ou JPEG, 256 Kio maximum.
                </p>
                <input
                  accept="image/png,image/jpeg"
                  aria-label="Logo du ticket"
                  disabled={busy}
                  hidden
                  onChange={(event) => void pickLogo(event)}
                  ref={fileInput}
                  type="file"
                />
                <div className="store-logo-actions">
                  <button
                    aria-describedby="store-logo-formats"
                    className="quiet"
                    disabled={busy}
                    onClick={() => {
                      fileInput.current?.click();
                    }}
                    type="button"
                  >
                    {logo ? 'Remplacer le logo' : 'Choisir un logo'}
                  </button>
                  {logo && (
                    <button
                      className="quiet"
                      disabled={busy}
                      onClick={() => {
                        setLogoChange(null);
                        setNotice('');
                      }}
                      type="button"
                    >
                      Retirer le logo
                    </button>
                  )}
                </div>
              </div>
              <button aria-busy={busy} className="primary" disabled={busy}>
                Enregistrer la fiche magasin
              </button>
            </form>
          </section>
          <section aria-labelledby="ticket-preview-heading" className="panel store-ticket-preview">
            <h2 id="ticket-preview-heading">En-tête du ticket</h2>
            <div className="store-ticket-paper">
              {logo && <img alt="Logo du magasin" src={`data:${logo.mime};base64,${logo.data}`} />}
              <strong>{profile.name || 'Nom du magasin'}</strong>
              {profile.address && <p className="store-ticket-address">{profile.address}</p>}
              {profile.taxId && <p>Identifiant fiscal {profile.taxId}</p>}
              <p className="store-ticket-title">Ticket de caisse</p>
            </div>
          </section>
        </div>
      )}
    </main>
  );
}
