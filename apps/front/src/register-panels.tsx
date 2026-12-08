import type { SubmitEvent } from 'react';

import type { Delivery, DocumentType, PaymentInput, SaleSummary } from '@checkoff/contracts';

import { displayPrice, formText } from './components.js';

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
    <p className="message">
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
}: Readonly<{
  busy: boolean;
  method: Method;
  onBack: () => void;
  onMethod: (method: Method) => void;
  onPay: () => void;
}>) {
  return (
    <section aria-label="Paiement" className="panel subpanel">
      <h2>Paiement</h2>
      <div className="actions">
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
        <button className="primary" disabled={busy} onClick={onPay}>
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
  busy,
  loyaltyCode,
  onAttach,
  onDetach,
}: Readonly<{
  busy: boolean;
  loyaltyCode: null | string;
  onAttach: (code: string, email: string) => void;
  onDetach: () => void;
}>) {
  function submit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    onAttach(formText(data, 'code').trim(), formText(data, 'email').trim());
  }

  return (
    <section aria-label="Carte de fidélité" className="panel subpanel">
      <h2>Carte de fidélité</h2>
      {loyaltyCode && <p>Carte associée : {loyaltyCode}</p>}
      <form className="inline-form" onSubmit={submit}>
        <label className="field">
          Code de carte
          <input maxLength={64} name="code" pattern="[A-Za-z0-9_\u002D]+" required />
        </label>
        <label className="field">
          E-mail (nouvelle carte)
          <input maxLength={254} name="email" type="email" />
        </label>
        <button disabled={busy}>Associer la carte</button>
        {loyaltyCode && (
          <button disabled={busy} onClick={onDetach} type="button">
            Détacher
          </button>
        )}
      </form>
    </section>
  );
}

export function HistoryPanel({
  busy,
  onChoose,
  sales,
}: Readonly<{ busy: boolean; onChoose: (id: string) => void; sales: SaleSummary[] }>) {
  return (
    <section aria-label="Ventes récentes" className="panel subpanel">
      <h2>Ventes récentes</h2>
      <ul className="history">
        {sales.map((record) => (
          <li key={record.id}>
            <button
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
  type,
}: Readonly<{
  busy: boolean;
  delivery: Delivery | undefined;
  hasCard: boolean;
  onEmail: (type: DocumentType) => void;
  type: DocumentType;
}>) {
  return (
    <button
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
  busy,
  deliveries,
  hasCard,
  invoiceIssued,
  onDownload,
  onEmail,
  onToggleInvoice,
  showBillingForm,
}: Readonly<{
  busy: boolean;
  deliveries: Deliveries;
  hasCard: boolean;
  invoiceIssued: boolean;
  onDownload: (type: DocumentType) => void;
  onEmail: (type: DocumentType) => void;
  onToggleInvoice: () => void;
  showBillingForm: boolean;
}>) {
  return (
    <div className="actions">
      <button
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
        type="ticket"
      />
      {invoiceIssued && (
        <>
          <button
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
            type="invoice"
          />
        </>
      )}
    </div>
  );
}
