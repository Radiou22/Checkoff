import type { SubmitEvent } from 'react';
import { useEffect, useId, useRef, useState } from 'react';

import type { Role, User, UserUpdate } from '@checkoff/contracts';
import { assignableRoles, userInput, userUpdate } from '@checkoff/contracts';

import type { checkoutApi } from './api.js';
import { ApiError } from './api.js';
import { CloseButton, displayError, formText } from './components.js';
import { Messages } from './register-panels.js';
import { roleDetails } from './roles.js';

type AccountsApi = Pick<
  ReturnType<typeof checkoutApi>,
  'accounts' | 'createAccount' | 'deleteAccount' | 'updateAccount'
>;
type Action = 'create' | 'delete' | 'save';
type Editor = 'create' | null | { id: string };

function byUsername(left: User, right: User): number {
  return left.username.localeCompare(right.username);
}

function describe(account: User): string {
  const details = [roleDetails[account.role].label];
  if (account.builtIn) details.push('Patron principal');
  if (account.active === false) details.push('Désactivé');

  return details.join(' · ');
}

/** Seuls les champs réellement modifiés partent au serveur : un compte inchangé n'est pas réécrit. */
function readChanges(data: FormData, account: User, role: Role, active: boolean): UserUpdate {
  const changes: UserUpdate = {};
  const username = formText(data, 'username').trim().toLowerCase();
  const password = formText(data, 'password');

  if (username !== account.username) changes.username = username;
  if (password) changes.password = password;
  if (role !== account.role) changes.role = role;
  if (active !== (account.active ?? true)) changes.active = active;

  return changes;
}

function Segmented<T extends boolean | string>({
  disabled,
  label,
  onChange,
  options,
  value,
}: Readonly<{
  disabled: boolean;
  label: string;
  onChange: (value: T) => void;
  options: { label: string; value: T }[];
  value: T;
}>) {
  const labelId = useId();

  return (
    <div className="field">
      <span id={labelId}>{label}</span>
      <div aria-labelledby={labelId} className="segmented" role="group">
        {options.map((option) => (
          <button
            aria-pressed={value === option.value}
            disabled={disabled}
            key={String(option.value)}
            onClick={() => {
              onChange(option.value);
            }}
            type="button"
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function AccountsPage({
  api,
  currentRole,
  currentUserId,
  onExpired,
}: Readonly<{
  api: AccountsApi;
  currentRole: Role;
  currentUserId: string;
  onExpired: (message?: string) => void;
}>) {
  const [accounts, setAccounts] = useState<User[]>([]);
  const [search, setSearch] = useState('');
  const [editor, setEditor] = useState<Editor>(null);
  const [role, setRole] = useState<Role>('cashier');
  const [active, setActive] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const [loading, setLoading] = useState(true);
  const [action, setAction] = useState<Action | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const locked = useRef(false);

  const selectedId = editor === 'create' ? undefined : editor?.id;
  const selected = accounts.find(({ id }) => id === selectedId);
  const creating = editor === 'create';
  const editorOpen = creating || selected !== undefined;
  const isSelf = selected?.id === currentUserId;
  const assignable = assignableRoles(currentRole);
  // Un gérant voit les comptes du patron et des gérants sans pouvoir les modifier.
  const readOnly = selected !== undefined && !isSelf && !assignable.includes(selected.role);
  const protectedAccess = selected?.builtIn === true || isSelf || readOnly;
  const roleChoices =
    selected && !assignable.includes(selected.role) ? [selected.role, ...assignable] : assignable;
  const busy = action !== null;

  const searchTerm = search.trim().toLowerCase();
  const visible = accounts.filter((account) => account.username.includes(searchTerm));

  useEffect(() => {
    let current = true;

    void api
      .accounts()
      .then((items) => {
        if (current) setAccounts(items);
      })
      .catch((error_: unknown) => {
        if (!current) return;
        if (error_ instanceof ApiError && error_.status === 401) onExpired();
        else setError(displayError(error_));
      })
      .finally(() => {
        if (current) setLoading(false);
      });

    return () => {
      current = false;
    };
  }, [api, onExpired]);

  function openEditor(next: Editor): void {
    const account = next === 'create' ? undefined : accounts.find(({ id }) => id === next?.id);

    setEditor(next);
    setRole(account?.role ?? 'cashier');
    setActive(account?.active ?? true);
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

  function create(data: FormData): void {
    const input = userInput.safeParse({
      password: formText(data, 'password'),
      role,
      username: formText(data, 'username'),
    });
    if (!input.success) {
      setError(
        'Renseigne un nom d’utilisateur de 3 à 64 caractères (lettres, chiffres, . _ -) et un mot de passe d’au moins 12 caractères.',
      );
      return;
    }

    void run('create', async () => {
      const created = await api.createAccount(input.data);
      setAccounts([...accounts, created].toSorted(byUsername));
      setSearch('');
      setEditor({ id: created.id });
      setNotice('Compte créé.');
    });
  }

  function update(data: FormData, account: User): void {
    const changes = readChanges(data, account, role, active);
    if (Object.keys(changes).length === 0) {
      setError('');
      setNotice('Aucune modification à enregistrer.');
      return;
    }

    const parsed = userUpdate.safeParse(changes);
    if (!parsed.success) {
      setNotice('');
      setError(
        'Le nom d’utilisateur doit compter 3 à 64 caractères (lettres, chiffres, . _ -) et le mot de passe au moins 12 caractères.',
      );
      return;
    }

    void run('save', async () => {
      const updated = await api.updateAccount(account.id, parsed.data);
      const credentialsChanged = parsed.data.username !== undefined || parsed.data.password;
      if (isSelf && credentialsChanged) {
        onExpired('Tes identifiants ont changé : reconnecte-toi.');
        return;
      }

      setAccounts(
        accounts.map((item) => (item.id === updated.id ? updated : item)).toSorted(byUsername),
      );
      setConfirming(false);
      setNotice('Compte mis à jour.');
    });
  }

  function save(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    const data = new FormData(event.currentTarget);

    if (creating) create(data);
    else if (selected) update(data, selected);
  }

  function remove(): void {
    if (!selected) return;

    void run('delete', async () => {
      await api.deleteAccount(selected.id);
      setAccounts(accounts.filter(({ id }) => id !== selected.id));
      openEditor(null);
      setNotice('Compte supprimé.');
    });
  }

  return (
    <main className="management accounts-management">
      <div className="management-heading">
        <h1>Gestion des comptes</h1>
        <button
          className="primary"
          disabled={loading || busy}
          onClick={() => {
            openEditor('create');
          }}
          type="button"
        >
          Ajouter un compte
        </button>
      </div>
      <Messages error={error} notice={notice} />
      <div className="management-layout">
        <section aria-label="Liste des comptes" className="panel management-list">
          <label className="field">
            Rechercher un compte
            <input
              onChange={(event) => {
                setSearch(event.target.value);
              }}
              type="search"
              value={search}
            />
          </label>
          {loading && <p role="status">Chargement des comptes…</p>}
          {!loading && !error && visible.length === 0 && <p>Aucun compte trouvé.</p>}
          {visible.length > 0 && (
            <ul>
              {visible.map((account) => (
                <li key={account.id}>
                  <button
                    aria-pressed={selectedId === account.id}
                    className="management-row"
                    disabled={busy}
                    onClick={() => {
                      openEditor({ id: account.id });
                    }}
                    type="button"
                  >
                    <span>
                      <strong>{account.username}</strong>
                      <small>{describe(account)}</small>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        {editorOpen && (
          <section aria-labelledby="account-editor-title" className="panel management-editor">
            <div className="management-editor-title">
              <h2 id="account-editor-title">
                {creating ? 'Nouveau compte' : 'Modifier le compte'}
              </h2>
              <CloseButton
                disabled={busy}
                onClose={() => {
                  openEditor(null);
                }}
              />
            </div>
            {selected?.builtIn && (
              <p className="muted">
                Compte du patron principal : il reste patron et actif, et ne peut pas être supprimé.
              </p>
            )}
            {isSelf && !selected.builtIn && (
              <p className="muted">
                C’est ton compte : tu ne peux ni le désactiver, ni changer ton rôle, ni le
                supprimer.
              </p>
            )}
            {readOnly && (
              <p className="muted">
                Ce compte relève d’un rôle que tu ne gères pas : seul le patron peut le modifier.
              </p>
            )}
            <form
              className="management-form"
              key={selected ? `account:${selected.id}` : 'create'}
              onSubmit={save}
            >
              <label className="field">
                Nom d’utilisateur
                <input
                  autoComplete="off"
                  defaultValue={selected?.username ?? ''}
                  disabled={busy || readOnly}
                  maxLength={64}
                  minLength={3}
                  name="username"
                  required
                />
              </label>
              <label className="field">
                {creating ? 'Mot de passe' : 'Nouveau mot de passe'}
                <input
                  autoComplete="new-password"
                  disabled={busy || readOnly}
                  maxLength={128}
                  minLength={12}
                  name="password"
                  placeholder={
                    creating ? '12 caractères minimum' : 'Laisser vide pour le conserver'
                  }
                  required={creating}
                  type="password"
                />
              </label>
              <label className="field">
                Rôle
                <select
                  disabled={busy || protectedAccess}
                  onChange={(event) => {
                    setRole(event.target.value as Role);
                  }}
                  value={role}
                >
                  {roleChoices.map((choice) => (
                    <option key={choice} value={choice}>
                      {roleDetails[choice].label}
                    </option>
                  ))}
                </select>
              </label>
              <p className="muted">{roleDetails[role].summary}</p>
              {selected && (
                <Segmented
                  disabled={busy || protectedAccess}
                  label="Statut"
                  onChange={setActive}
                  options={[
                    { label: 'Actif', value: true },
                    { label: 'Désactivé', value: false },
                  ]}
                  value={active}
                />
              )}
              <button
                aria-busy={action === 'create' || action === 'save'}
                className="primary"
                disabled={busy || readOnly}
              >
                {creating ? 'Créer le compte' : 'Enregistrer'}
              </button>
            </form>
            {selected && !protectedAccess && (
              <div className="actions">
                {confirming ? (
                  <>
                    <p>
                      Ses sessions seront fermées. Les ventes déjà enregistrées sont conservées.
                    </p>
                    <button
                      aria-busy={action === 'delete'}
                      className="danger"
                      disabled={busy}
                      onClick={remove}
                      type="button"
                    >
                      Confirmer la suppression
                    </button>
                    <button
                      disabled={busy}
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
                    disabled={busy}
                    onClick={() => {
                      setConfirming(true);
                    }}
                    type="button"
                  >
                    Supprimer le compte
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
