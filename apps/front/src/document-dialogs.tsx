import type { ReactNode, SubmitEvent } from 'react';
import { useState } from 'react';

import type {
  BillingDetails,
  Delivery,
  DocumentType,
  Printer,
  PrintJob,
} from '@checkoff/contracts';

import { displayPrice, formText } from './components.js';
import { StepDialog, StepFooter } from './step-dialog.js';

const sendLabels: Record<DocumentType, { check: string; send: string }> = {
  invoice: { check: 'Vérifier l’envoi de la facture', send: 'Envoyer la facture' },
  ticket: { check: 'Vérifier l’envoi du ticket', send: 'Envoyer le ticket' },
};

const deliveryTitles: Record<Delivery['status'], string> = {
  failed: 'Échec de l’envoi',
  pending: 'Envoi en attente',
  sent: 'Ticket envoyé',
};

/** Bouton d'envoi par e-mail : relit le suivi tant que l'envoi est en attente. */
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
  onEmail: () => void;
  sending: boolean;
  type: DocumentType;
}>) {
  const labels = sendLabels[type];

  return (
    <button
      aria-busy={sending}
      disabled={busy || !hasCard || delivery?.status === 'sent'}
      onClick={onEmail}
      type="button"
    >
      {delivery?.status === 'pending' ? labels.check : labels.send}
    </button>
  );
}

type Handoff = 'email' | 'pdf' | 'printer';

/** Imprimante du poste : la remise du ticket la propose dès qu'une imprimante est déclarée. */
export interface TicketPrinting {
  onChoose: (id: string) => void;
  onPrint: () => Promise<boolean>;
  printers: readonly Printer[];
  printing: boolean;
  printJob: null | PrintJob;
  stationPrinter: string;
}

const printTitles: Record<PrintJob['state'], string> = {
  failed: 'Échec de l’impression',
  pending: 'Impression en cours',
  printed: 'Ticket imprimé',
  sent: 'Impression en cours',
};

function printerName(printer: Printer): string {
  return printer.online ? printer.name : `${printer.name} (hors ligne)`;
}

/** Un poste, une imprimante : le choix reste dans ce navigateur. */
function PrinterSelect({
  busy,
  onChoose,
  printers,
  station,
}: Readonly<{
  busy: boolean;
  onChoose: (id: string) => void;
  printers: readonly Printer[];
  station: Printer | undefined;
}>) {
  return (
    <label className="field">
      Imprimante de ce poste
      <select
        disabled={busy}
        onChange={(event) => {
          onChoose(event.target.value);
        }}
        value={station?.id ?? ''}
      >
        <option disabled value="">
          Choisir…
        </option>
        {printers.map((item) => (
          <option key={item.id} value={item.id}>
            {printerName(item)}
          </option>
        ))}
      </select>
    </label>
  );
}

/**
 * Remise du ticket en deux étapes : le choix entre l'imprimante du poste, le PDF et l'envoi par
 * e-mail, puis son résultat. Le choix lance aussitôt l'action ; la fenêtre n'avance que si elle a
 * abouti. Sans imprimante déclarée, le PDF tient lieu d'impression.
 */
export function TicketDialog({
  busy,
  delivery,
  downloading,
  email,
  messages,
  onClose,
  onDownload,
  onEmail,
  printing,
  sending,
  totalCents,
}: Readonly<{
  busy: boolean;
  delivery: Delivery | undefined;
  downloading: boolean;
  /** Adresse du client, connue seulement si une carte de fidélité est associée à la vente. */
  email: string | undefined;
  messages?: ReactNode;
  onClose: () => void;
  onDownload: () => Promise<boolean>;
  onEmail: () => Promise<boolean>;
  printing?: TicketPrinting;
  sending: boolean;
  totalCents: number;
}>) {
  const [handoff, setHandoff] = useState<Handoff | null>(null);
  const hasCard = email !== undefined;
  const printers = printing?.printers ?? [];
  const station = printers.find((item) => item.id === printing?.stationPrinter);
  const job = printing?.printJob ?? null;
  const waiting = job?.state === 'pending' || job?.state === 'sent';

  function download(): void {
    void onDownload();
  }

  function resend(): void {
    void onEmail();
  }

  function reprint(): void {
    void printing?.onPrint();
  }

  const actions: Record<Handoff, () => Promise<boolean>> = {
    email: onEmail,
    pdf: onDownload,
    printer: () => printing?.onPrint() ?? Promise.resolve(false),
  };

  async function choose(next: Handoff): Promise<void> {
    if (await actions[next]()) setHandoff(next);
  }

  const shared = {
    busy,
    label: 'Ticket de caisse',
    messages,
    onClose,
    steps: ['Remise', 'Ticket'],
  };

  if (handoff === null) {
    return (
      <StepDialog
        {...shared}
        description={`Vente encaissée de ${displayPrice(totalCents)}.`}
        step={0}
        title="Comment remettre le ticket ?"
      >
        <div className="step-dialog-choices">
          {printing && printers.length > 0 && (
            <>
              {(printers.length > 1 || !station) && (
                <PrinterSelect
                  busy={busy}
                  onChoose={printing.onChoose}
                  printers={printers}
                  station={station}
                />
              )}
              <button
                aria-busy={printing.printing || waiting}
                className="step-dialog-choice"
                disabled={busy || !station || waiting}
                onClick={() => {
                  void choose('printer');
                }}
                type="button"
              >
                <strong>{job ? 'Réimprimer le ticket (duplicata)' : 'Imprimer le ticket'}</strong>
                <span className="muted">
                  {station
                    ? `Sur l’imprimante ${printerName(station)}.`
                    : 'Choisis d’abord l’imprimante de ce poste.'}
                </span>
              </button>
            </>
          )}
          <button
            aria-busy={downloading}
            className="step-dialog-choice"
            disabled={busy}
            onClick={() => {
              void choose('pdf');
            }}
            type="button"
          >
            {printers.length > 0 ? (
              <>
                <strong>Télécharger le ticket</strong>
                <span className="muted">PDF à imprimer ailleurs ou à garder.</span>
              </>
            ) : (
              <>
                <strong>Imprimer le ticket</strong>
                <span className="muted">Télécharge le PDF à imprimer.</span>
              </>
            )}
          </button>
          <button
            aria-busy={sending}
            className="step-dialog-choice"
            disabled={busy || !hasCard || delivery?.status === 'sent'}
            onClick={() => {
              void choose('email');
            }}
            type="button"
          >
            <strong>Envoyer le ticket par e-mail</strong>
            <span className="muted">
              {hasCard ? email : 'Associe une carte de fidélité pour l’envoyer.'}
            </span>
          </button>
        </div>
        <StepFooter>
          <button disabled={busy} onClick={onClose} type="button">
            Plus tard
          </button>
        </StepFooter>
      </StepDialog>
    );
  }

  if (handoff === 'printer') {
    return (
      <StepDialog
        {...shared}
        description={station ? `Imprimante ${printerName(station)}.` : undefined}
        step={1}
        title={printTitles[job?.state ?? 'pending']}
      >
        <StepFooter>
          <button aria-busy={downloading} disabled={busy} onClick={download} type="button">
            Télécharger le PDF
          </button>
          <button
            aria-busy={printing?.printing === true || waiting}
            disabled={busy || waiting}
            onClick={reprint}
            type="button"
          >
            Réimprimer (duplicata)
          </button>
          <button className="primary" disabled={busy} onClick={onClose} type="button">
            Terminer
          </button>
        </StepFooter>
      </StepDialog>
    );
  }

  if (handoff === 'pdf') {
    return (
      <StepDialog
        {...shared}
        description="Ouvre le PDF téléchargé pour l’imprimer et le remettre au client."
        step={1}
        title="Ticket prêt à imprimer"
      >
        <StepFooter>
          <button aria-busy={downloading} disabled={busy} onClick={download} type="button">
            Télécharger à nouveau
          </button>
          <button className="primary" disabled={busy} onClick={onClose} type="button">
            Terminer
          </button>
        </StepFooter>
      </StepDialog>
    );
  }

  return (
    <StepDialog
      {...shared}
      description={`Adresse d’envoi : ${email ?? ''}`}
      step={1}
      title={deliveryTitles[delivery?.status ?? 'pending']}
    >
      <StepFooter>
        <SendButton
          busy={busy}
          delivery={delivery}
          hasCard={hasCard}
          onEmail={resend}
          sending={sending}
          type="ticket"
        />
        <button className="primary" disabled={busy} onClick={onClose} type="button">
          Terminer
        </button>
      </StepFooter>
    </StepDialog>
  );
}

const invoiceSteps = ['Client', 'Adresse', 'Facture'] as const;

/**
 * Facture en trois étapes : nom du client, adresse, puis la facture émise à télécharger ou à
 * envoyer. Les valeurs proposées viennent de la carte de fidélité ; le caissier peut les corriger.
 */
export function InvoiceDialog({
  busy,
  defaults,
  delivery,
  downloading,
  email,
  issued,
  issuing,
  messages,
  onClose,
  onDownload,
  onEmail,
  onIssue,
  sending,
}: Readonly<{
  busy: boolean;
  defaults: BillingDetails;
  delivery: Delivery | undefined;
  downloading: boolean;
  email: string | undefined;
  issued: boolean;
  issuing: boolean;
  messages?: ReactNode;
  onClose: () => void;
  onDownload: () => void;
  onEmail: () => void;
  onIssue: (input: BillingDetails) => void;
  sending: boolean;
}>) {
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState(defaults);
  const current = issued ? 2 : step;

  const shared = {
    busy,
    label: 'Facture',
    messages,
    onClose,
    step: current,
    steps: invoiceSteps,
  };

  function saveName(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();

    setDraft({ ...draft, name: formText(new FormData(event.currentTarget), 'name') });
    setStep(1);
  }

  function issue(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    const input = { ...draft, address: formText(new FormData(event.currentTarget), 'address') };

    setDraft(input);
    onIssue(input);
  }

  if (current === 0) {
    return (
      <StepDialog {...shared} title="À quel nom établir la facture ?">
        <form className="step-dialog-form" onSubmit={saveName}>
          <label className="field">
            Nom du client
            <input defaultValue={draft.name} maxLength={120} name="name" required />
          </label>
          <StepFooter>
            <button className="primary" disabled={busy}>
              Continuer
            </button>
          </StepFooter>
        </form>
      </StepDialog>
    );
  }

  if (current === 1) {
    return (
      <StepDialog {...shared} title="Où l’adresser ?">
        <form className="step-dialog-form" onSubmit={issue}>
          <label className="field">
            Adresse postale de facturation
            <input defaultValue={draft.address} maxLength={240} name="address" required />
          </label>
          <StepFooter>
            <button
              disabled={busy}
              onClick={() => {
                setStep(0);
              }}
              type="button"
            >
              Retour
            </button>
            <button aria-busy={issuing} className="primary" disabled={busy}>
              Émettre la facture
            </button>
          </StepFooter>
        </form>
      </StepDialog>
    );
  }

  return (
    <StepDialog
      {...shared}
      description={email ? `Adresse d’envoi : ${email}` : undefined}
      title="Facture émise"
    >
      <StepFooter>
        <button aria-busy={downloading} disabled={busy} onClick={onDownload} type="button">
          Télécharger la facture
        </button>
        <SendButton
          busy={busy}
          delivery={delivery}
          hasCard={email !== undefined}
          onEmail={onEmail}
          sending={sending}
          type="invoice"
        />
        <button className="primary" disabled={busy} onClick={onClose} type="button">
          Terminer
        </button>
      </StepFooter>
    </StepDialog>
  );
}
