import type {
  DocumentType,
  PaymentInput,
  Printer,
  PrintJob,
  SaleSummary,
} from '@checkoff/contracts';

import { displayPrice, formText } from './components.js';
import type { RegisterAction } from './use-register.js';

type Method = PaymentInput['method'];

export function Messages({ error, notice }: Readonly<{ error: string; notice: string }>) {
  return (
    <>
      {error && (
        <div className="message error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="message" role="status">
          {notice}
        </div>
      )}
    </>
  );
}

/** Encaissement interrompu : rappelle le mode et le montant qui seront rejoués. */
export function PendingNotice({ pending }: Readonly<{ pending: PaymentInput }>) {
  return (
    <p className="message warning">
      Encaissement {pending.method === 'card' ? 'par carte' : 'en espèces'} de{' '}
      {displayPrice(pending.tenderedCents)} interrompu : reprends-le pour terminer la vente. Le
      panier ne peut plus être modifié.
    </p>
  );
}

export function PaymentPanel({
  busy,
  method,
  onBack,
  onMethod,
  onPay,
  paying,
}: Readonly<{
  busy: boolean;
  method: Method;
  onBack: () => void;
  onMethod: (method: Method) => void;
  onPay: () => void;
  paying?: boolean;
}>) {
  return (
    <section aria-label="Paiement" className="panel subpanel">
      <h2>Paiement</h2>
      <div className="actions">
        <div aria-label="Mode de paiement" className="segmented" role="group">
          <button
            aria-pressed={method === 'cash'}
            disabled={busy}
            onClick={() => {
              onMethod('cash');
            }}
          >
            Espèces
          </button>
          <button
            aria-pressed={method === 'card'}
            disabled={busy}
            onClick={() => {
              onMethod('card');
            }}
          >
            Carte (simulation)
          </button>
        </div>
        <button aria-busy={paying} className="primary" disabled={busy} onClick={onPay}>
          Valider le paiement
        </button>
        <button disabled={busy} onClick={onBack}>
          Retour
        </button>
      </div>
    </section>
  );
}

export function LoyaltyPanel({
  action,
  busy,
  onAttach,
  onCreate,
}: Readonly<{
  action: null | RegisterAction;
  busy: boolean;
  onAttach: (code: string) => void;
  /** Ouvre la création guidée d'une carte. */
  onCreate: () => void;
}>) {
  return (
    <section aria-label="Carte de fidélité" className="panel subpanel loyalty-panel">
      <h2>Carte de fidélité</h2>
      <form
        className="actions inline-form"
        onSubmit={(event) => {
          event.preventDefault();
          onAttach(formText(new FormData(event.currentTarget), 'code').trim());
        }}
      >
        <label className="field">
          Code d’une carte existante
          <input disabled={busy} maxLength={64} name="code" required />
        </label>
        <button aria-busy={action === 'attachCard'} disabled={busy}>
          Associer la carte
        </button>
        <button className="primary" disabled={busy} onClick={onCreate} type="button">
          Créer une carte
        </button>
      </form>
    </section>
  );
}

export function HistoryPanel({
  action,
  busy,
  onChoose,
  sales,
}: Readonly<{
  action?: null | RegisterAction;
  busy: boolean;
  onChoose: (id: string) => void;
  sales: SaleSummary[];
}>) {
  return (
    <section aria-label="Ventes récentes" className="panel subpanel">
      <h2>Ventes récentes</h2>
      <ul className="history">
        {sales.map((record) => (
          <li key={record.id}>
            <button
              aria-busy={action === `sale:${record.id}`}
              disabled={busy}
              onClick={() => {
                onChoose(record.id);
              }}
            >
              {new Date(record.createdAt).toLocaleString('fr-FR')} ·{' '}
              {record.status === 'paid' ? 'Encaissée' : 'Ouverte'} ·{' '}
              {displayPrice(record.totals.totalCents)}
            </button>
          </li>
        ))}
      </ul>
      {sales.length === 0 && <p className="muted">Aucune vente enregistrée.</p>}
    </section>
  );
}

export function DocumentsPanel({
  action,
  busy,
  invoiceIssued,
  onChoosePrinter,
  onOpen,
  onPrint,
  printers,
  printJob,
  stationPrinter,
}: Readonly<{
  action?: null | RegisterAction;
  busy: boolean;
  invoiceIssued: boolean;
  onChoosePrinter: (id: string) => void;
  onOpen: (type: DocumentType) => void;
  onPrint: () => void;
  printers: readonly Printer[];
  printJob: null | PrintJob;
  stationPrinter: string;
}>) {
  const station = printers.find((item) => item.id === stationPrinter);
  const waiting = printJob?.state === 'pending' || printJob?.state === 'sent';
  return (
    <div className="actions">
      {printers.length > 0 && (
        <>
          {/* Un poste, une imprimante : le choix reste dans ce navigateur. */}
          {(printers.length > 1 || !station) && (
            <label className="field">
              Imprimante de ce poste
              <select
                disabled={busy}
                onChange={(event) => {
                  onChoosePrinter(event.target.value);
                }}
                value={station?.id ?? ''}
              >
                <option disabled value="">
                  Choisir…
                </option>
                {printers.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                    {item.online ? '' : ' (hors ligne)'}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            aria-busy={action === 'print' || waiting}
            disabled={busy || !station || waiting}
            onClick={onPrint}
          >
            {printJob ? 'Réimprimer (duplicata)' : 'Imprimer le ticket'}
          </button>
        </>
      )}
      <button
        disabled={busy}
        onClick={() => {
          onOpen('ticket');
        }}
      >
        Remettre le ticket
      </button>
      <button
        disabled={busy}
        onClick={() => {
          onOpen('invoice');
        }}
      >
        {invoiceIssued ? 'Voir la facture' : 'Préparer la facture'}
      </button>
    </div>
  );
}
