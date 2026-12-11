import type { SubmitEvent } from 'react';

import type {
  Delivery,
  DocumentType,
  LoyaltyInput,
  PaymentInput,
  Printer,
  PrintJob,
  SaleSummary,
} from '@checkoff/contracts';

import { displayPrice, formText, LoyaltyFields, readLoyaltyFields } from './components.js';
import type { RegisterAction } from './use-register.js';

type Method = PaymentInput['method'];
type Deliveries = Partial<Record<DocumentType, Delivery>>;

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
  createdCode,
  onAttach,
  onCreate,
  onDownload,
}: Readonly<{
  action: null | RegisterAction;
  busy: boolean;
  createdCode: string;
  onAttach: (code: string) => void;
  onCreate: (input: LoyaltyInput) => void;
  onDownload: () => void;
}>) {
  function submit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    onCreate(readLoyaltyFields(new FormData(event.currentTarget)));
  }

  return (
    <section aria-label="Carte de fidélité" className="panel subpanel loyalty-panel">
      <h2>Carte de fidélité</h2>
      <form className="actions inline-form" key={createdCode} onSubmit={submit}>
        <LoyaltyFields disabled={busy} />
        <button aria-busy={action === 'createCard'} className="primary" disabled={busy}>
          Créer la carte
        </button>
      </form>
      {createdCode && (
        <div className="actions">
          <span>Code de la carte {createdCode}</span>
          <button aria-busy={action === 'downloadCard'} disabled={busy} onClick={onDownload}>
            Télécharger la carte
          </button>
        </div>
      )}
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

const sendLabels: Record<DocumentType, { check: string; send: string }> = {
  invoice: { check: 'Vérifier l’envoi de la facture', send: 'Envoyer la facture' },
  ticket: { check: 'Vérifier l’envoi du ticket', send: 'Envoyer le ticket' },
};

/** Bouton d'envoi par mail : relit le suivi tant que l'envoi est en attente. */
function SendButton({
  busy,
  delivery,
  hasCard,
  onEmail,
  sending,
  type,
}: Readonly<{
  busy: boolean;
  delivery: Delivery | undefined;
  hasCard: boolean;
  onEmail: (type: DocumentType) => void;
  sending: boolean;
  type: DocumentType;
}>) {
  return (
    <button
      aria-busy={sending}
      disabled={busy || !hasCard || delivery?.status === 'sent'}
      onClick={() => {
        onEmail(type);
      }}
    >
      {delivery?.status === 'pending' ? sendLabels[type].check : sendLabels[type].send}
    </button>
  );
}

export function DocumentsPanel({
  action,
  busy,
  deliveries,
  hasCard,
  invoiceIssued,
  onChoosePrinter,
  onDownload,
  onEmail,
  onPrint,
  onToggleInvoice,
  printers,
  printJob,
  showBillingForm,
  stationPrinter,
}: Readonly<{
  action?: null | RegisterAction;
  busy: boolean;
  deliveries: Deliveries;
  hasCard: boolean;
  invoiceIssued: boolean;
  onChoosePrinter: (id: string) => void;
  onDownload: (type: DocumentType) => void;
  onEmail: (type: DocumentType) => void;
  onPrint: () => void;
  onToggleInvoice: () => void;
  printers: readonly Printer[];
  printJob: null | PrintJob;
  showBillingForm: boolean;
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
        aria-busy={action === 'download:ticket'}
        disabled={busy}
        onClick={() => {
          onDownload('ticket');
        }}
      >
        Télécharger le ticket
      </button>
      {!invoiceIssued && (
        <button aria-expanded={showBillingForm} disabled={busy} onClick={onToggleInvoice}>
          Préparer la facture
        </button>
      )}
      <SendButton
        busy={busy}
        delivery={deliveries.ticket}
        hasCard={hasCard}
        onEmail={onEmail}
        sending={action === 'email:ticket'}
        type="ticket"
      />
      {invoiceIssued && (
        <>
          <button
            aria-busy={action === 'download:invoice'}
            disabled={busy}
            onClick={() => {
              onDownload('invoice');
            }}
          >
            Télécharger la facture
          </button>
          <SendButton
            busy={busy}
            delivery={deliveries.invoice}
            hasCard={hasCard}
            onEmail={onEmail}
            sending={action === 'email:invoice'}
            type="invoice"
          />
        </>
      )}
    </div>
  );
}
