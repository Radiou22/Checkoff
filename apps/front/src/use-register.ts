import type { RefObject } from 'react';
import { useRef, useState } from 'react';

import type {
  Article,
  BillingDetails,
  Delivery,
  DocumentType,
  PaymentInput,
  Sale,
  SaleSummary,
} from '@checkoff/contracts';
import { gencod } from '@checkoff/contracts';

import type { checkoutApi } from './api.js';
import { ApiError } from './api.js';
import { displayError, displayPrice, isPriced, tenderedCents } from './components.js';
import type { Live } from './live.js';
import { useLiveEvent } from './live.js';

export type Api = ReturnType<typeof checkoutApi>;

export type Panel = 'history' | 'loyalty' | 'payment' | null;

interface Options {
  api: Api;
  /** Champ de saisie, qui reprend le focus après un ajout au clavier. */
  entryRef: RefObject<HTMLInputElement | null>;
  /** Fin de session ; le message éventuel s'affiche sur l'écran de connexion. */
  exit: (message?: string) => void;
  initialSale: null | Sale;
  /** Évènements temps réel : suivi des envois de justificatifs de la vente affichée. */
  live: Live;
  onArticle: (article: Article) => void;
}

function nextEntry(value: string, key: string, maxLength: number): string {
  if (key === 'C') return '';
  if (key === '⌫') return value.slice(0, -1);
  if (key === '.' && /[.,]/.test(value)) return value;
  return (value + key).slice(0, maxLength);
}

/**
 * État et actions de la caisse : panier, encaissement et reprise, fidélité, justificatifs. Les
 * composants d'affichage ne reçoivent que des valeurs et des rappels ; toute la logique et les
 * appels à l'API passent par ce hook. Une seule action à la fois (`run`) : un double clic ne
 * lance pas deux requêtes.
 */
export function useRegister({ api, entryRef, exit, initialSale, live, onArticle }: Options) {
  const [sale, setSale] = useState(initialSale);
  const [selected, setSelected] = useState<Article | null>(initialSale?.lines.at(-1) ?? null);
  const [scan, setScan] = useState('');
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PaymentInput['method']>('cash');
  const [panel, setPanel] = useState<Panel>(null);
  const [recent, setRecent] = useState<SaleSummary[]>([]);
  const [showInvoice, setShowInvoice] = useState(false);
  const [issued, setIssued] = useState(false);
  const [deliveries, setDeliveries] = useState<Partial<Record<DocumentType, Delivery>>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const locked = useRef(false);
  const paid = sale?.status === 'paid';
  // Encaissement interrompu (réponse perdue) : la vente est figée jusqu'à sa reprise à l'identique.
  const pending = paid ? null : (sale?.pendingPayment ?? null);
  const frozen = paid || pending !== null;
  const cashMode = panel === 'payment' && method === 'cash';

  // Le job runner annonce l'envoi ou l'échec : plus besoin de redemander l'état du justificatif.
  useLiveEvent(live, (event) => {
    if (event.type !== 'delivery' || event.saleId !== sale?.id) return;
    const { delivery, documentType } = event;
    // Seuls les justificatifs demandés depuis cet écran sont suivis.
    if (!deliveries[documentType]) return;
    setDeliveries((previous) => ({ ...previous, [documentType]: delivery }));
    if (delivery.status === 'sent') setNotice('Justificatif envoyé.');
    else if (delivery.status === 'failed')
      setError(delivery.lastError ?? 'Le justificatif n’a pas pu être envoyé.');
  });

  async function run(action: () => Promise<void>): Promise<boolean> {
    if (locked.current) return false;
    locked.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
      return true;
    } catch (error_) {
      if (error_ instanceof ApiError && error_.status === 401) exit();
      else setError(displayError(error_));

      return false;
    } finally {
      setBusy(false);
      locked.current = false;
    }
  }

  async function ensureSale() {
    if (sale?.status === 'open') return sale;
    const next = await api.create();
    setSale(next);
    return next;
  }

  function selectArticle(article: Article, focusEntry: boolean): void {
    setSelected(article);
    setScan('');
    if (focusEntry) entryRef.current?.focus();
  }

  async function add(article: Article, focusEntry = true) {
    if (!isPriced(article))
      throw new Error('Renseigne le prix et la TVA de cet article avant de le vendre.');
    const current = await ensureSale();
    const quantity = current.lines.find((line) => line.gencod === article.gencod)?.quantity ?? 0;
    setSale(await api.line(current.id, article.gencod, quantity + 1));
    selectArticle(article, focusEntry);
  }

  async function addByCode(code: string, fromCamera = false): Promise<void> {
    if (!gencod.safeParse(code).success) {
      throw new Error('Saisis un code-barres de 8 à 14 chiffres.');
    }

    const article = await api.scanArticle(code);
    onArticle(article);

    if (!isPriced(article)) {
      selectArticle(article, !fromCamera);
      throw new Error('Renseigne le prix et la TVA de cet article dans la base articles.');
    }

    await add(article, !fromCamera);
  }

  async function reload(id: string): Promise<void> {
    try {
      setSale(await api.find(id));
    } catch {
      // La vente affichée reste valable si la relecture échoue aussi.
    }
  }

  async function finalize(current: Sale, body: PaymentInput): Promise<void> {
    let result: Sale;
    try {
      result = await api.pay(current.id, body);
    } catch (error_) {
      // Une coupure peut laisser l'encaissement en suspens : la vente relue l'indique.
      await reload(current.id);
      throw error_;
    }
    setSale(result);
    setPanel(null);
    setNotice(
      result.payment?.changeCents
        ? 'Monnaie à rendre : ' + displayPrice(result.payment.changeCents)
        : 'Vente encaissée.',
    );
  }

  function pay(): void {
    if (!sale) return;
    void run(async () => {
      const tendered = method === 'cash' ? tenderedCents(amount) : sale.totals.totalCents;
      if (tendered === null) throw new Error('Saisis un montant valide, par exemple 10,50.');
      await finalize(sale, { method, tenderedCents: tendered });
    });
  }

  function chooseSale(next: Sale): void {
    setSale(next);
    setSelected(next.lines.at(-1) ?? null);
    setPanel(null);
    setAmount('');
    setScan('');
    setShowInvoice(false);
    setIssued(false);
    setDeliveries({});
  }

  /** Entrée du clavier ou du formulaire : paiement en cours, sinon ajout par GENCOD. */
  function enter(): void {
    if (panel === 'payment') {
      pay();
      return;
    }
    void run(() => addByCode(scan.trim()));
  }

  return {
    amount,
    attach: (code: string, email: string): void => {
      void run(async () => {
        const current = await ensureSale();
        if (email) await api.createCard(code, email);
        setSale(await api.link(current.id, code));
        setPanel(null);
        setNotice('Carte de fidélité associée.');
      });
    },
    busy,
    cashMode,
    change: (code: string, quantity: number): void => {
      if (!sale) return;
      void run(async () => {
        setSale(
          quantity ? await api.line(sale.id, code, quantity) : await api.removeLine(sale.id, code),
        );
      });
    },
    choose: (article: Article): void => {
      void run(() => add(article));
    },
    closeRegister: (): void => {
      void run(async () => {
        await api.closeRegister();
        exit('Caisse clôturée : le rapport de la caisse est envoyé à la direction.');
      });
    },
    deliveries,
    detach: (): void => {
      if (!sale) return;
      void run(async () => {
        setSale(await api.link(sale.id, null));
        setPanel(null);
      });
    },
    download: (type: DocumentType): void => {
      if (!sale) return;
      void run(async () => {
        const url = URL.createObjectURL(await api.pdf(sale.id, type));
        const link = globalThis.document.createElement('a');
        link.href = url;
        link.download = `${type}-${sale.id}.pdf`;
        link.click();
        setTimeout(() => {
          URL.revokeObjectURL(url);
        }, 30_000);
      });
    },
    email: (type: DocumentType): void => {
      if (!sale) return;
      const waiting = deliveries[type]?.status === 'pending';
      void run(async () => {
        const result = await (waiting ? api.status(sale.id, type) : api.queue(sale.id, type));
        setDeliveries((previous) => ({ ...previous, [type]: result }));
        if (result.status === 'failed')
          setError(result.lastError ?? 'Le justificatif n’a pas pu être envoyé.');
        else
          setNotice(
            result.status === 'sent' ? 'Justificatif envoyé.' : 'Justificatif en attente d’envoi.',
          );
      });
    },
    enter,
    error,
    frozen,
    invoiceOpen: issued || showInvoice,
    issue: (body: BillingDetails): void => {
      if (!sale) return;
      void run(async () => {
        await api.issue(sale.id, body);
        setIssued(true);
        setShowInvoice(false);
        setNotice('Facture émise.');
      });
    },
    keypress: (key: string): void => {
      if (key === 'Entrée') {
        enter();
        return;
      }
      if (cashMode) setAmount((value) => nextEntry(value, key, 12));
      else setScan((value) => nextEntry(value, key, 14));
    },

    method,

    newSale: (): void => {
      void run(async () => {
        chooseSale(await api.create());
      });
    },

    notice,

    openSale: (id: string): void => {
      void run(async () => {
        chooseSale(await api.find(id));
      });
    },

    paid,

    panel,

    pay,

    pending,

    recent,

    resume: (): void => {
      if (!sale || !pending) return;
      void run(() => finalize(sale, pending));
    },

    sale,

    scan,

    scanFromCamera: (code: string): Promise<boolean> => {
      return run(() => addByCode(code, true));
    },

    selected,

    setEntry: (value: string): void => {
      (cashMode ? setAmount : setScan)(value.slice(0, 14));
    },

    setMethod,

    setPanel,

    showBillingForm: showInvoice && !issued,

    startPayment: (): void => {
      setPanel('payment');
      entryRef.current?.focus();
    },

    toggleHistory: (): void => {
      void run(async () => {
        if (panel === 'history') setPanel(null);
        else {
          const recentSales = await api.recent();
          setRecent(recentSales.items);
          setPanel('history');
        }
      });
    },

    toggleInvoice: (): void => {
      setShowInvoice(!showInvoice);
    },

    togglePanel: (next: Exclude<Panel, null>): void => {
      setPanel(panel === next ? null : next);
    },
  };
}
