import type { SubmitEvent } from 'react';
import { useEffect, useRef, useState } from 'react';

import type { LoyaltyCard } from '@checkoff/contracts';
import { loyaltyBarcode } from '@checkoff/contracts';

import type { checkoutApi } from './api.js';
import { ApiError, downloadPdf } from './api.js';
import { displayError, LoyaltyFields, readLoyaltyFields } from './components.js';
import { Messages } from './register-panels.js';

type CardsApi = Pick<
  ReturnType<typeof checkoutApi>,
  'cardPdf' | 'cards' | 'deleteCard' | 'updateCard'
>;
type Action = 'delete' | 'download' | 'save';

function fullName(card: LoyaltyCard): string {
  return [card.firstName, card.lastName].filter(Boolean).join(' ');
}

export function LoyaltyCardsPage({
  api,
  onExpired,
}: Readonly<{ api: CardsApi; onExpired: () => void }>) {
  const [cards, setCards] = useState<LoyaltyCard[]>([]);
  const [search, setSearch] = useState('');
  const [selectedCode, setSelectedCode] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [loading, setLoading] = useState(true);
  const [action, setAction] = useState<Action | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const locked = useRef(false);

  const selected = cards.find(({ code }) => code === selectedCode);
  const searchTerm = search.trim().toLowerCase();
  const visible = cards.filter((card) =>
    [fullName(card), card.email, card.code].some((value) =>
      value.toLowerCase().includes(searchTerm),
    ),
  );

  useEffect(() => {
    let active = true;

    void api
      .cards()
      .then((items) => {
        if (active) setCards(items);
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
  }, [api, onExpired]);

  function select(code: string): void {
    setSelectedCode(code);
    setConfirming(false);
    setError('');
    setNotice('');
  }

  async function run(nextAction: Action, work: () => Promise<void>): Promise<void> {
    if (locked.current) return;

    locked.current = true;
    setAction(nextAction);
    setError('');
    setNotice('');

    try {
      await work();
    } catch (error_) {
      if (error_ instanceof ApiError && error_.status === 401) onExpired();
      else setError(displayError(error_));
    } finally {
      locked.current = false;
      setAction(null);
    }
  }

  function save(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!selected) return;

    const input = readLoyaltyFields(new FormData(event.currentTarget));
    void run('save', async () => {
      const updated = await api.updateCard(selected.code, input);
      setCards(cards.map((card) => (card.code === updated.code ? updated : card)));
      setConfirming(false);
      setNotice('Carte mise à jour.');
    });
  }

  function download(): void {
    if (!selected) return;

    void run('download', async () => {
      downloadPdf(await api.cardPdf(selected.code), `carte-fidelite-${selected.code}.pdf`);
    });
  }

  function remove(): void {
    if (!selected) return;

    void run('delete', async () => {
      await api.deleteCard(selected.code);
      setCards(cards.filter(({ code }) => code !== selected.code));
      select('');
      setNotice('Carte supprimée.');
    });
  }

  return (
    <main className="management loyalty-management">
      <div className="management-heading">
        <h1>Cartes de fidélité</h1>
      </div>
      <Messages error={error} notice={notice} />
      <div className="management-layout">
        <section aria-label="Liste des cartes de fidélité" className="panel management-list">
          <label className="field">
            Rechercher une carte
            <input
              onChange={(event) => {
                setSearch(event.target.value);
              }}
              type="search"
              value={search}
            />
          </label>
          {loading && <p role="status">Chargement des cartes…</p>}
          {!loading && !error && visible.length === 0 && <p>Aucune carte trouvée.</p>}
          {visible.length > 0 && (
            <ul>
              {visible.map((card) => (
                <li key={card.code}>
                  <button
                    aria-pressed={selectedCode === card.code}
                    className="management-row"
                    disabled={action !== null}
                    onClick={() => {
                      select(card.code);
                    }}
                    type="button"
                  >
                    <span>
                      <strong>{fullName(card) || 'Nom à renseigner'}</strong>
                      <small>{card.email}</small>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        {selected && (
          <section aria-label="Modifier la carte" className="panel management-editor">
            <div className="management-editor-title">
              <h2>Modifier la carte</h2>
              <button
                disabled={action !== null}
                onClick={() => {
                  select('');
                }}
                type="button"
              >
                Fermer
              </button>
            </div>
            <p className="muted">Code {selected.code}</p>
            <form className="management-form" key={selected.code} onSubmit={save}>
              <LoyaltyFields card={selected} disabled={action !== null} />
              <button aria-busy={action === 'save'} className="primary" disabled={action !== null}>
                Enregistrer
              </button>
            </form>
            <div className="actions">
              {selected.firstName &&
                selected.lastName &&
                loyaltyBarcode.safeParse(selected.code).success && (
                  <button
                    aria-busy={action === 'download'}
                    disabled={action !== null}
                    onClick={download}
                    type="button"
                  >
                    Télécharger la carte
                  </button>
                )}
              {confirming ? (
                <>
                  <p>Les ventes associées seront dissociées de cette carte.</p>
                  <button
                    aria-busy={action === 'delete'}
                    className="danger"
                    disabled={action !== null}
                    onClick={remove}
                    type="button"
                  >
                    Confirmer la suppression
                  </button>
                  <button
                    disabled={action !== null}
                    onClick={() => {
                      setConfirming(false);
                    }}
                    type="button"
                  >
                    Annuler
                  </button>
                </>
              ) : (
                <button
                  className="danger"
                  disabled={action !== null}
                  onClick={() => {
                    setConfirming(true);
                  }}
                  type="button"
                >
                  Supprimer la carte
                </button>
              )}
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
