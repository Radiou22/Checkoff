import type { SubmitEvent } from 'react';
import { useEffect, useState } from 'react';

import type { Printer, PrinterCreated } from '@checkoff/contracts';

import type { checkoutApi } from './api.js';
import { ApiError } from './api.js';
import { displayError, formText } from './components.js';

type PrinterApi = Pick<
  ReturnType<typeof checkoutApi>,
  'createPrinter' | 'printers' | 'revokePrinter'
>;

function without(list: readonly Printer[], id: string): Printer[] {
  return list.filter((item) => item.id !== id);
}

/**
 * Imprimantes de tickets du magasin : une par poste de caisse, pilotée par son agent
 * d'impression (tools/receipt-printer). Le jeton du poste n'est montré qu'à la création.
 */
export function PrinterSettings({
  api,
  onExpired,
}: Readonly<{ api: PrinterApi; onExpired: () => void }>) {
  const [printers, setPrinters] = useState<Printer[]>([]);
  const [created, setCreated] = useState<null | PrinterCreated>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    void api
      .printers()
      .then((list) => {
        if (active) setPrinters(list);
      })
      .catch((error_: unknown) => {
        if (!active) return;
        if (error_ instanceof ApiError && error_.status === 401) onExpired();
        else setError(displayError(error_));
      });
    return () => {
      active = false;
    };
  }, [api, onExpired]);

  async function run(work: () => Promise<void>): Promise<void> {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (error_) {
      if (error_ instanceof ApiError && error_.status === 401) onExpired();
      else setError(displayError(error_));
    } finally {
      setBusy(false);
    }
  }

  function add(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    const form = event.currentTarget;
    const name = formText(new FormData(form), 'name').trim();
    void run(async () => {
      const result = await api.createPrinter(name);
      setCreated(result);
      setPrinters((list) => [...list, result.printer]);
      form.reset();
    });
  }

  function revoke(printer: Printer): void {
    void run(async () => {
      await api.revokePrinter(printer.id);
      setPrinters((list) => without(list, printer.id));
      if (created?.printer.id === printer.id) setCreated(null);
    });
  }

  return (
    <section aria-label="Imprimantes de tickets" className="panel">
      <h2>Imprimantes de tickets</h2>
      <p className="muted">
        Une imprimante par poste de caisse. Sur le poste, l’agent d’impression la relie à Checkoff
        avec son jeton.
      </p>
      {error && (
        <p className="management-error" role="alert">
          {error}
        </p>
      )}
      {created && (
        <div className="management-notice" role="status">
          <p>
            Imprimante {created.printer.name} créée. Copie son jeton maintenant : il ne sera plus
            affiché.
          </p>
          <code>{created.token}</code>
        </div>
      )}
      <ul className="printer-list">
        {printers.map((printer) => (
          <li key={printer.id}>
            <span>{printer.name}</span>
            <span className="muted">{printer.online ? 'En ligne' : 'Hors ligne'}</span>
            <button
              className="danger"
              disabled={busy}
              onClick={() => {
                revoke(printer);
              }}
              type="button"
            >
              Révoquer
            </button>
          </li>
        ))}
      </ul>
      <form className="management-form" onSubmit={add}>
        <label className="field">
          Nom de l’imprimante
          <input disabled={busy} maxLength={60} name="name" placeholder="Caisse 1" required />
        </label>
        <button aria-busy={busy} className="primary" disabled={busy}>
          Ajouter l’imprimante
        </button>
      </form>
    </section>
  );
}
