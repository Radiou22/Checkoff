import { useRef, useState } from 'react';

import type { Article, Sale } from '@checkoff/contracts';

import { useBarcodeScanner } from './barcode-scanner.js';
import { CameraScanner } from './camera-scanner.js';
import { CardDialog } from './card-dialog.js';
import { ArticleCard, Basket, Catalog, displayPrice, Keypad } from './components.js';
import { DisplayPairingDialog } from './display-pairing.js';
import { InvoiceDialog, TicketDialog } from './document-dialogs.js';
import type { Live } from './live.js';
import {
  DocumentsPanel,
  HistoryPanel,
  LoyaltyPanel,
  Messages,
  PaymentPanel,
  PendingNotice,
} from './register-panels.js';
import type { Api } from './use-register.js';
import { useRegister } from './use-register.js';
import { isMac, useScale, WeighPanel } from './weigh-panel.js';

/** Écran de caisse : assemble les composants d'affichage autour de l'état de `useRegister`. */
export function Register({
  active,
  api,
  articles,
  exit,
  initialSale,
  live,
  onArticle,
}: Readonly<{
  active: boolean;
  api: Api;
  articles: Article[];
  exit: (message?: string) => void;
  initialSale: null | Sale;
  live: Live;
  onArticle: (article: Article) => void;
}>) {
  const entryRef = useRef<HTMLInputElement>(null);
  const register = useRegister({ api, entryRef, exit, initialSale, live, onArticle });
  const { action, busy, cashMode, dialog, frozen, paid, panel, pending, sale } = register;
  const paying = panel === 'payment';
  const { weighing } = register;
  // Le trackpad ne sert de balance que sur un Mac : relevé une fois, à l'ouverture de la caisse.
  const [trackpad] = useState(isMac);
  /** Pop-up d'appairage d'un téléphone en afficheur client. */
  const [pairing, setPairing] = useState(false);
  // Douchette hors du champ de saisie : mêmes conditions que la caméra, et aucune fenêtre ouverte.
  useBarcodeScanner(
    register.scanFromScanner,
    active && !frozen && !paying && !weighing && dialog === null && !pairing,
  );
  const scale = useScale(api, active && weighing !== null && trackpad);
  const customer = sale?.loyaltyCustomer;
  const customerName =
    customer?.firstName && customer.lastName
      ? `${customer.firstName} ${customer.lastName}`
      : sale?.loyaltyCode;
  const messages = <Messages error={register.error} notice={register.notice} />;
  const billingDefaults = {
    address: customer?.billingAddress ?? '',
    name: [customer?.firstName, customer?.lastName].filter(Boolean).join(' '),
  };

  return (
    <main className="register" hidden={!active}>
      {pairing && (
        <DisplayPairingDialog
          api={api}
          live={live}
          onClose={() => {
            setPairing(false);
          }}
        />
      )}
      <div className="workspace">
        <Catalog
          action={action}
          available={register.available}
          choose={register.choose}
          disabled={busy || frozen || paying}
          items={articles}
          selected={register.selected?.gencod}
        />
        <div className="center">
          <ArticleCard article={register.selected} />
          {weighing && (
            <WeighPanel
              article={weighing}
              busy={busy}
              onCancel={register.cancelWeighing}
              onConfirm={register.weigh}
              onError={register.weighingError}
              scale={scale}
              trackpad={trackpad}
            />
          )}
          <form
            className="scan-form"
            hidden={weighing !== null}
            onSubmit={(event) => {
              event.preventDefault();
              register.enter();
            }}
          >
            <label className="field">
              {cashMode ? 'Montant reçu en espèces (€)' : 'Saisie du code-barres'}
              <input
                disabled={frozen || (paying && !cashMode)}
                inputMode={cashMode ? 'decimal' : 'numeric'}
                onChange={(event) => {
                  register.setEntry(event.target.value);
                }}
                placeholder={cashMode ? '0,00' : 'Scanner ou saisir un code-barres'}
                readOnly={busy}
                ref={entryRef}
                value={cashMode ? register.amount : register.scan}
              />
            </label>
          </form>
          {active && !frozen && !paying && !weighing && (
            <CameraScanner onCode={register.scanFromCamera} paused={busy} />
          )}
          {!weighing && (
            <Keypad
              decimal={cashMode}
              disabled={busy || frozen || (paying && !cashMode)}
              enterBusy={action === 'scan' || action === 'pay'}
              onKey={register.keypress}
            />
          )}
        </div>
        <Basket
          action={action}
          busy={busy || paying || pending !== null}
          change={register.change}
          sale={sale}
        />
      </div>
      {dialog === null && messages}
      {pending && <PendingNotice pending={pending} />}
      {paid && (
        <section aria-label="Justificatifs" className="panel subpanel">
          <h2>Justificatifs</h2>
          {customer && <p>Adresse d’envoi du client&nbsp;: {customer.email}</p>}
          <DocumentsPanel
            busy={busy}
            invoiceIssued={register.invoiceIssued}
            onOpen={register.openDialog}
          />
        </section>
      )}
      {dialog === 'ticket' && (
        <TicketDialog
          busy={busy}
          delivery={register.deliveries.ticket}
          downloading={action === 'download:ticket'}
          email={customer?.email}
          messages={messages}
          onClose={register.closeDialog}
          onDownload={() => register.download('ticket')}
          onEmail={() => register.email('ticket')}
          printing={{
            onChoose: register.choosePrinter,
            onPrint: register.print,
            printers: register.printers,
            printing: action === 'print',
            printJob: register.printJob,
            stationPrinter: register.stationPrinter,
          }}
          sending={action === 'email:ticket'}
          totalCents={sale?.totals.totalCents ?? 0}
        />
      )}
      {dialog === 'invoice' && (
        <InvoiceDialog
          busy={busy}
          defaults={billingDefaults}
          delivery={register.deliveries.invoice}
          downloading={action === 'download:invoice'}
          email={customer?.email}
          issued={register.invoiceIssued}
          issuing={action === 'issue'}
          messages={messages}
          onClose={register.closeDialog}
          onDownload={() => {
            void register.download('invoice');
          }}
          onEmail={() => {
            void register.email('invoice');
          }}
          onIssue={register.issue}
          sending={action === 'email:invoice'}
        />
      )}
      {dialog === 'card' && (
        <CardDialog
          attaching={action === 'attachCard'}
          busy={busy}
          code={register.createdCardCode}
          creating={action === 'createCard'}
          downloading={action === 'downloadCard'}
          messages={messages}
          onAttach={frozen ? undefined : register.attachCreatedCard}
          onClose={register.closeDialog}
          onCreate={register.createCard}
          onDownload={register.downloadCard}
        />
      )}
      {paying && (
        <PaymentPanel
          busy={busy}
          method={register.method}
          onBack={() => {
            register.setPanel(null);
          }}
          onMethod={register.setMethod}
          onPay={register.pay}
          paying={action === 'pay'}
        />
      )}
      {panel === 'loyalty' && (
        <LoyaltyPanel
          action={action}
          busy={busy}
          onAttach={register.attachCard}
          onCreate={() => {
            register.openDialog('card');
          }}
        />
      )}
      {panel === 'history' && (
        <HistoryPanel
          action={action}
          busy={busy}
          onChoose={register.openSale}
          sales={register.recent}
        />
      )}
      <footer className="panel actions command-bar">
        <button
          aria-expanded={panel === 'loyalty'}
          disabled={busy || frozen || paying}
          onClick={() => {
            register.togglePanel('loyalty');
          }}
        >
          Fidélité
        </button>
        <button
          aria-busy={action === 'newSale'}
          disabled={busy || paying}
          onClick={register.newSale}
        >
          Nouvelle vente
        </button>
        <button
          aria-busy={action === 'history'}
          aria-expanded={panel === 'history'}
          disabled={busy || paying}
          onClick={register.toggleHistory}
        >
          Ventes récentes
        </button>
        <button
          aria-haspopup="dialog"
          disabled={busy}
          onClick={() => {
            setPairing(true);
          }}
          type="button"
        >
          Afficheur client
        </button>
        <button
          aria-busy={action === 'closeRegister'}
          disabled={busy}
          onClick={register.closeRegister}
        >
          Clôturer la caisse
        </button>
        <div className="actions command-end">
          {customerName && (
            <div className="customer-badge">
              <span>{customerName}</span>
              {!frozen && (
                <button
                  aria-busy={action === 'detachCard'}
                  aria-label="Dissocier le client de la vente"
                  disabled={busy || paying}
                  onClick={register.detach}
                  type="button"
                >
                  ×
                </button>
              )}
            </div>
          )}
          {pending ? (
            <button
              aria-busy={action === 'resume'}
              className="primary checkout-action"
              disabled={busy}
              onClick={register.resume}
            >
              Reprendre l’encaissement
            </button>
          ) : (
            <button
              className="primary checkout-action"
              disabled={busy || paid || !sale?.lines.length}
              onClick={register.startPayment}
            >
              Encaisser {displayPrice(sale?.totals.totalCents ?? 0)}
            </button>
          )}
        </div>
      </footer>
    </main>
  );
}
