import type { SubmitEvent } from 'react';
import { useEffect, useRef, useState } from 'react';

import type { LoyaltyCard, LoyaltyInput } from '@checkoff/contracts';
import { loyaltyBarcode, loyaltyInput } from '@checkoff/contracts';

import type { checkoutApi } from './api.js';
import { ApiError, downloadPdf } from './api.js';
import { CardDialog } from './card-dialog.js';
import { CloseButton, displayError, LoyaltyFields, readLoyaltyFields } from './components.js';
import { Messages } from './register-panels.js';

type CardsApi = Pick<
  ReturnType<typeof checkoutApi>,
  'cardPdf' | 'cards' | 'createCard' | 'deleteCard' | 'updateCard'
>;
type Action = 'create' | 'delete' | 'download' | 'save';
type Editor = null | { code: string };

const invalidCard = 'Renseigne un prénom, un nom et un e-mail valides.';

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
  const [creating, setCreating] = useState(false);
  const [createdCode, setCreatedCode] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [loading, setLoading] = useState(true);
  const [action, setAction] = useState<Action | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const locked = useRef(false);

  const selectedCode = editor?.code;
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

  function openEditor(next: Editor): void {
    setEditor(next);
    setConfirming(false);
    setError('');
    setNotice('');
  }

  function openCreation(): void {
    setCreating(true);
    setCreatedCode('');
    setError('');
    setNotice('');
  }

  /** Une fois la carte créée, la fenêtre se ferme sur sa fiche. */
  function closeCreation(): void {
    setCreating(false);
    if (createdCode) openEditor({ code: createdCode });
  }

  function create(input: LoyaltyInput): void {
    const parsed = loyaltyInput.safeParse(input);
    if (!parsed.success) {
      setError(invalidCard);
      return;
    }

    void run('create', async () => {
      const { code } = await api.createCard(parsed.data);
      const card = { ...parsed.data, billingAddress: parsed.data.billingAddress || null, code };

      setCards([...cards, card].toSorted((left, right) => left.code.localeCompare(right.code)));
      setSearch('');
      setCreatedCode(code);
    });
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
      setError(invalidCard);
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

  function download(code: string): void {
    void run('download', async () => {
      downloadPdf(await api.cardPdf(code), `carte-fidelite-${code}.pdf`);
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
          onClick={openCreation}
          type="button"
        >
          Ajouter une carte
        </button>
      </div>
      {!creating && <Messages error={error} notice={notice} />}
      {creating && (
        <CardDialog
          busy={action !== null}
          code={createdCode}
          creating={action === 'create'}
          downloading={action === 'download'}
          messages={<Messages error={error} notice={notice} />}
          onClose={closeCreation}
          onCreate={create}
          onDownload={() => {
            download(createdCode);
          }}
        />
      )}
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
        {selected && (
          <section aria-labelledby="loyalty-editor-title" className="panel management-editor">
            <div className="management-editor-title">
              <h2 id="loyalty-editor-title">Modifier la carte</h2>
              <CloseButton
                disabled={action !== null}
                onClose={() => {
                  openEditor(null);
                }}
              />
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
                    onClick={() => {
                      download(selected.code);
                    }}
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
