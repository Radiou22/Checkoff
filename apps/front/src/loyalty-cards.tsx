import type { SubmitEvent } from 'react';
import { useEffect, useRef, useState } from 'react';

import type { LoyaltyCard } from '@checkoff/contracts';
import { loyaltyBarcode, loyaltyInput } from '@checkoff/contracts';

import type { checkoutApi } from './api.js';
import { ApiError, downloadPdf } from './api.js';
import { displayError, LoyaltyFields, readLoyaltyFields } from './components.js';
import { Messages } from './register-panels.js';

type CardsApi = Pick<
  ReturnType<typeof checkoutApi>,
  'cardPdf' | 'cards' | 'createCard' | 'deleteCard' | 'updateCard'
>;
type Action = 'create' | 'delete' | 'download' | 'save';
type Editor = 'create' | null | { code: string };

function fullName(card: LoyaltyCard): string {
  return [card.firstName, card.lastName].filter(Boolean).join(' ');
}

export function LoyaltyCardsPage({
  api,
  onExpired,
}: Readonly<{ api: CardsApi; onExpired: () => void }>) {
  const [cards, setCards] = useState<LoyaltyCard[]>([]);
  const [search, setSearch] = useState('');
  const [editor, setEditor] = useState<Editor>(null);
  const [confirming, setConfirming] = useState(false);
  const [loading, setLoading] = useState(true);
  const [action, setAction] = useState<Action | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const locked = useRef(false);

  const selectedCode = editor === 'create' ? undefined : editor?.code;
  const selected = cards.find(({ code }) => code === selectedCode);
  const creating = editor === 'create';
  const editorTitle = creating ? 'Nouvelle carte' : 'Modifier la carte';
  const editorOpen = creating || selected !== undefined;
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

  function openEditor(next: Editor): void {
    setEditor(next);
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
    const input = loyaltyInput.safeParse(readLoyaltyFields(new FormData(event.currentTarget)));
    if (!input.success) {
      setNotice('');
      setError('Renseigne un prénom, un nom et un e-mail valides.');
      return;
    }

    if (creating) {
      void run('create', async () => {
        const { code } = await api.createCard(input.data);
        const card = { ...input.data, code };
        setCards([...cards, card].toSorted((left, right) => left.code.localeCompare(right.code)));
        setSearch('');
        openEditor({ code });
        setNotice('Carte de fidélité créée.');
      });
      return;
    }

    if (!selected) return;
    void run('save', async () => {
      const updated = await api.updateCard(selected.code, input.data);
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
      openEditor(null);
      setNotice('Carte supprimée.');
    });
  }

  return (
    <main className="management loyalty-management">
      <div className="management-heading">
        <h1>Cartes de fidélité</h1>
        <button
          className="primary"
          disabled={loading || action !== null}
          onClick={() => {
            openEditor('create');
          }}
          type="button"
        >
          Ajouter une carte
        </button>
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
                      openEditor({ code: card.code });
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
        {editorOpen && (
          <section aria-labelledby="loyalty-editor-title" className="panel management-editor">
            <div className="management-editor-title">
              <h2 id="loyalty-editor-title">{editorTitle}</h2>
              <button
                disabled={action !== null}
                onClick={() => {
                  openEditor(null);
                }}
                type="button"
              >
                Fermer
              </button>
            </div>
            {selected && <p className="muted">Code {selected.code}</p>}
            <form
              className="management-form"
              key={selected ? `card:${selected.code}` : 'create'}
              onSubmit={save}
            >
              <LoyaltyFields card={selected} disabled={action !== null} />
              <button
                aria-busy={action === 'create' || action === 'save'}
                className="primary"
                disabled={action !== null}
              >
                {creating ? 'Créer la carte' : 'Enregistrer'}
              </button>
            </form>
            {selected && (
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
            )}
          </section>
        )}
      </div>
    </main>
  );
}
