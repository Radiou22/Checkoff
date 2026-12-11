import type { RefObject } from 'react';
import { useEffect, useRef, useState } from 'react';

import type {
  Article,
  BillingDetails,
  Delivery,
  DocumentType,
  LoyaltyInput,
  PaymentInput,
  PricedArticle,
  Printer,
  PrintJob,
  Sale,
  SaleSummary,
} from '@checkoff/contracts';
import {
  code as cardCode,
  gencod,
  loyaltyBarcode,
  loyaltyBarcodeLength,
  maxWeighedGrams,
} from '@checkoff/contracts';

import type { checkoutApi } from './api.js';
import { ApiError, downloadPdf } from './api.js';
import type { ScanOutcome } from './camera-scanner.js';
import { cameraOutcome } from './camera-scanner.js';
import {
  displayError,
  displayPrice,
  displayWeight,
  isPriced,
  tenderedCents,
} from './components.js';
import type { Live } from './live.js';
import { useLiveEvent } from './live.js';
import { productCode } from './product-code.js';
import { useAvailability } from './use-availability.js';

export type Api = ReturnType<typeof checkoutApi>;

/** Imprimante de ce poste, gardée dans le navigateur (un poste de caisse, une imprimante). */
const printerKey = 'checkoff:printer';

function storedPrinter(): string {
  try {
    return globalThis.localStorage.getItem(printerKey) ?? '';
  } catch {
    return '';
  }
}

function storePrinter(id: string): void {
  try {
    globalThis.localStorage.setItem(printerKey, id);
  } catch {
    // Stockage refusé (navigation privée) : le choix vaut pour cette session seulement.
  }
}

/** Message après la demande : une imprimante hors ligne imprimera à son retour. */
export function printNotice(job: PrintJob, printers: readonly Printer[]): string {
  const printer = printers.find((item) => item.id === job.printerId);
  const sent = job.kind === 'duplicate' ? 'Duplicata envoyé' : 'Ticket envoyé';
  if (printer && !printer.online)
    return `${sent} : l’imprimante ${printer.name} est hors ligne, il sortira à son retour.`;
  return `${sent} à l’imprimante${printer ? ' ' + printer.name : ''}.`;
}

export type Panel = 'history' | 'loyalty' | 'payment' | null;

/** Parcours guidé ouvert dans une fenêtre modale à étapes. */
export type Dialog = 'card' | DocumentType | null;

export type RegisterAction =
  | 'attachCard'
  | 'camera'
  | 'closeRegister'
  | 'createCard'
  | 'detachCard'
  | 'downloadCard'
  | 'history'
  | 'issue'
  | 'newSale'
  | 'pay'
  | 'print'
  | 'resume'
  | 'scan'
  | 'weigh'
  | `article:${string}`
  | `download:${DocumentType}`
  | `email:${DocumentType}`
  | `quantity:${string}:${number}`
  | `sale:${string}`;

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
  const [createdCardCode, setCreatedCardCode] = useState('');
  const available = useAvailability(api.inventory, live);
  const [sale, setSale] = useState(initialSale);
  const [selected, setSelected] = useState<Article | null>(initialSale?.lines.at(-1) ?? null);
  const [scan, setScan] = useState('');
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PaymentInput['method']>('cash');
  const [panel, setPanel] = useState<Panel>(null);
  const [recent, setRecent] = useState<SaleSummary[]>([]);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [deliveries, setDeliveries] = useState<Partial<Record<DocumentType, Delivery>>>({});
  const [action, setAction] = useState<null | RegisterAction>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  /** Article vendu au poids en attente de sa pesée. */
  const [weighing, setWeighing] = useState<(Article & PricedArticle) | null>(null);
  const locked = useRef(false);
  /**
   * Justificatifs demandés depuis cet écran (`null`) et dernier état annoncé en direct. Une ref et
   * non un état : l'annonce peut arriver avant que React ait affiché la réponse de la demande.
   */
  const followed = useRef<Partial<Record<DocumentType, Delivery | null>>>({});
  const busy = action !== null;
  const paid = sale?.status === 'paid';
  const invoiceIssued = sale?.invoiceIssued === true;
  // Encaissement interrompu (réponse perdue) : la vente est figée jusqu'à sa reprise à l'identique.
  const pending = paid ? null : (sale?.pendingPayment ?? null);
  const frozen = paid || pending !== null;
  const cashMode = panel === 'payment' && method === 'cash';

  // Le job runner annonce l'envoi ou l'échec : plus besoin de redemander l'état du justificatif.
  const [printers, setPrinters] = useState<Printer[]>([]);
  const [stationPrinter, setStationPrinter] = useState(storedPrinter);
  /** Dernière impression demandée pour la vente affichée. */
  const [printJob, setPrintJob] = useState<null | PrintJob>(null);

  useEffect(() => {
    let active = true;
    // Sans imprimante déclarée ou sans réponse, la caisse garde le ticket PDF.
    void api
      .printers()
      .then((list) => {
        if (!active) return;
        setPrinters(list);
        // Une seule imprimante au magasin : c'est celle du poste.
        const [only] = list;
        if (list.length === 1 && only) setStationPrinter((current) => current || only.id);
      })
      .catch(() => null);
    return () => {
      active = false;
    };
  }, [api]);

  useLiveEvent(live, (event) => {
    if (event.type !== 'print' || event.job.saleId !== sale?.id) return;
    setPrintJob(event.job);
    if (event.job.state === 'printed') setNotice('Ticket imprimé.');
    else if (event.job.state === 'failed')
      setError(
        `Ticket non imprimé : ${event.job.error ?? 'erreur de l’imprimante'} Télécharge-le ou envoie-le par mail.`,
      );
  });

  useLiveEvent(live, (event) => {
    if (event.type !== 'delivery' || event.saleId !== sale?.id) return;
    const { delivery, documentType } = event;
    // Seuls les justificatifs demandés depuis cet écran sont suivis.
    if (followed.current[documentType] === undefined) return;
    followed.current[documentType] = delivery;
    setDeliveries((previous) => ({ ...previous, [documentType]: delivery }));
    if (delivery.status === 'sent') setNotice('Justificatif envoyé.');
    else if (delivery.status === 'failed')
      setError(delivery.lastError ?? 'Le justificatif n’a pas pu être envoyé.');
  });

  /** `report` reçoit le message d'erreur à la place de la page (la caméra l'affiche elle-même). */
  async function run(
    nextAction: RegisterAction,
    work: () => Promise<unknown>,
    report: (message: string) => void = setError,
  ): Promise<boolean> {
    if (locked.current) return false;
    locked.current = true;
    setAction(nextAction);
    setError('');
    setNotice('');
    try {
      await work();
      return true;
    } catch (error_) {
      if (error_ instanceof ApiError && error_.status === 401) exit();
      else report(displayError(error_));

      return false;
    } finally {
      setAction(null);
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

  /** Refuse d'aller au-delà du stock connu, au lieu de l'apprendre à l'encaissement. */
  function checkStock(code: string, quantity: number, weighed = false): void {
    const left = available(code);
    if (left === undefined || quantity <= left) return;
    if (left === 0) throw new Error('Cet article est en rupture de stock.');
    const rest = weighed ? displayWeight(left) : String(left);
    throw new Error(`Stock insuffisant : il n’en reste que ${rest}.`);
  }

  async function add(article: Article, focusEntry = true) {
    if (!isPriced(article))
      throw new Error('Renseigne le prix et la TVA de cet article avant de le vendre.');
    const inBasket = sale?.lines.find((line) => line.gencod === article.gencod)?.quantity ?? 0;
    if (article.soldByWeight) {
      // Le poids (en grammes) est demandé avant tout ajout : la pesée s'ajoute à la ligne existante.
      checkStock(article.gencod, inBasket + 1, true);
      setWeighing(article);
      selectArticle(article, false);
      return;
    }
    checkStock(article.gencod, inBasket + 1);
    const current = await ensureSale();
    const quantity = current.lines.find((line) => line.gencod === article.gencod)?.quantity ?? 0;
    setSale(await api.line(current.id, article.gencod, quantity + 1));
    selectArticle(article, focusEntry);
  }

  async function addWeight(article: Article & PricedArticle, grams: number): Promise<void> {
    const inBasket = sale?.lines.find((line) => line.gencod === article.gencod)?.quantity ?? 0;
    const total = inBasket + grams;
    if (total > maxWeighedGrams)
      throw new Error(`Au plus ${String(maxWeighedGrams / 1000)} kg de ${article.name} par vente.`);
    checkStock(article.gencod, total, true);
    const current = await ensureSale();
    const quantity = current.lines.find((line) => line.gencod === article.gencod)?.quantity ?? 0;
    setSale(await api.line(current.id, article.gencod, quantity + grams));
    setWeighing(null);
    setNotice(`${article.name} : ${displayWeight(grams)} ajouté au panier.`);
    entryRef.current?.focus();
  }

  async function linkCard(code: string, focusEntry: boolean): Promise<void> {
    if (!cardCode.safeParse(code).success) throw new Error('Saisis un code de carte valide.');

    const current = await ensureSale();
    setSale(await api.link(current.id, code));
    setScan('');
    setPanel(null);
    setNotice('Carte de fidélité associée.');
    if (focusEntry) entryRef.current?.focus();
  }

  /** Ajoute l'article ou associe la carte lus, et renvoie ce qui a été pris en compte. */
  async function addByCode(code: string, fromCamera = false): Promise<string> {
    if (loyaltyBarcode.safeParse(code).success) {
      await linkCard(code, !fromCamera);
      return 'Carte de fidélité associée';
    }
    if (!gencod.safeParse(code).success) {
      throw new Error('Saisis un code-barres d’article ou de carte de fidélité.');
    }

    const article = await api.scanArticle(code);
    onArticle(article);

    if (!isPriced(article)) {
      selectArticle(article, !fromCamera);
      throw new Error('Renseigne le prix et la TVA de cet article dans la base articles.');
    }

    await add(article, !fromCamera);
    return article.soldByWeight ? `À peser : ${article.name}` : `Ajouté : ${article.name}`;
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
    setDialog('ticket');
    setNotice(
      result.payment?.changeCents
        ? 'Monnaie à rendre : ' + displayPrice(result.payment.changeCents)
        : 'Vente encaissée.',
    );
  }

  function pay(): void {
    if (!sale) return;
    void run('pay', async () => {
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
    setDialog(null);
    setDeliveries({});
    setPrintJob(null);
    followed.current = {};
  }

  /** Entrée du clavier ou du formulaire : paiement en cours, sinon ajout par GENCOD. */
  function enter(): void {
    if (panel === 'payment') {
      pay();
      return;
    }
    void run('scan', () => addByCode(scan.trim()));
  }

  return {
    action,
    amount,
    attachCard: (code: string): void => {
      void run('attachCard', () => linkCard(code, true));
    },
    attachCreatedCard: (): void => {
      void run('attachCard', async () => {
        await linkCard(createdCardCode, true);
        setDialog(null);
      });
    },
    available,
    busy,
    cancelWeighing: (): void => {
      setWeighing(null);
      entryRef.current?.focus();
    },
    cashMode,
    change: (code: string, quantity: number): void => {
      if (!sale) return;
      void run(`quantity:${code}:${quantity}`, async () => {
        const before = sale.lines.find((line) => line.gencod === code)?.quantity ?? 0;
        if (quantity > before) checkStock(code, quantity);
        setSale(
          quantity ? await api.line(sale.id, code, quantity) : await api.removeLine(sale.id, code),
        );
      });
    },
    choose: (article: Article): void => {
      void run(`article:${article.gencod}`, () => add(article));
    },
    choosePrinter: (id: string): void => {
      setStationPrinter(id);
      storePrinter(id);
    },
    closeDialog: (): void => {
      setDialog(null);
    },
    closeRegister: (): void => {
      void run('closeRegister', async () => {
        await api.closeRegister();
        exit('Caisse clôturée : le rapport de la caisse est envoyé à la direction.');
      });
    },
    createCard: (input: LoyaltyInput): void => {
      void run('createCard', async () => {
        const card = await api.createCard(input);
        setCreatedCardCode(card.code);
        setNotice('Carte de fidélité créée.');
      });
    },
    createdCardCode,
    deliveries,
    detach: (): void => {
      if (!sale) return;
      void run('detachCard', async () => {
        setSale(await api.link(sale.id, null));
        setPanel(null);
        entryRef.current?.focus();
      });
    },
    dialog,
    download: (type: DocumentType): Promise<boolean> => {
      if (!sale) return Promise.resolve(false);
      return run(`download:${type}`, async () => {
        downloadPdf(await api.pdf(sale.id, type), `${type}-${sale.id}.pdf`);
      });
    },
    downloadCard: (): void => {
      void run('downloadCard', async () => {
        downloadPdf(await api.cardPdf(createdCardCode), `carte-fidelite-${createdCardCode}.pdf`);
      });
    },
    email: (type: DocumentType): Promise<boolean> => {
      if (!sale) return Promise.resolve(false);
      const waiting = deliveries[type]?.status === 'pending';
      // Une nouvelle demande oublie les annonces de la précédente.
      if (!waiting) followed.current[type] = null;
      return run(`email:${type}`, async () => {
        const request = waiting
          ? api.status(sale.id, type)
          : api.queue(sale.id, type, sale.loyaltyCustomer?.email);
        const result = await request.catch(async (error_: unknown) => {
          if (error_ instanceof ApiError && error_.code === 'recipient_changed') {
            await reload(sale.id);
          }
          throw error_;
        });
        // Le job runner a pu annoncer l'envoi avant la réponse : sa nouvelle prime sur « en attente ».
        const latest = result.status === 'pending' ? (followed.current[type] ?? result) : result;
        followed.current[type] = latest;
        setDeliveries((previous) => ({ ...previous, [type]: latest }));
        if (latest.status === 'failed')
          setError(latest.lastError ?? 'Le justificatif n’a pas pu être envoyé.');
        else
          setNotice(
            latest.status === 'sent' ? 'Justificatif envoyé.' : 'Justificatif en attente d’envoi.',
          );
      });
    },
    enter,
    error,
    frozen,
    invoiceIssued,
    issue: (body: BillingDetails): void => {
      if (!sale) return;
      void run('issue', async () => {
        await api.issue(sale.id, body);
        setSale({ ...sale, invoiceIssued: true });
        setNotice('Facture émise.');
      });
    },
    keypress: (key: string): void => {
      if (key === 'Entrée') {
        enter();
        return;
      }
      if (cashMode) setAmount((value) => nextEntry(value, key, 12));
      else setScan((value) => nextEntry(value, key, loyaltyBarcodeLength));
    },
    method,
    newSale: (): void => {
      void run('newSale', async () => {
        chooseSale(await api.create());
      });
    },
    notice,

    openDialog: (next: Exclude<Dialog, null>): void => {
      if (next === 'card') setCreatedCardCode('');
      setError('');
      setNotice('');
      setDialog(next);
    },

    openSale: (id: string): void => {
      void run(`sale:${id}`, async () => {
        chooseSale(await api.find(id));
      });
    },

    paid,

    panel,

    pay,

    pending,

    /**
     * Ticket proposé au client (loi AGEC) : envoyé à l'imprimante du poste à la demande. Le
     * suivi arrive par le temps réel ; le ticket PDF reste le dernier recours.
     */
    print: (): Promise<boolean> => {
      if (!sale) return Promise.resolve(false);
      if (!stationPrinter) {
        setError('Choisis l’imprimante de ce poste.');
        return Promise.resolve(false);
      }
      return run('print', async () => {
        const job = await api.printTicket(sale.id, stationPrinter);
        setPrintJob(job);
        setNotice(printNotice(job, printers));
      });
    },
    printers,
    printJob,
    recent,
    resume: (): void => {
      if (!sale || !pending) return;
      void run('resume', () => finalize(sale, pending));
    },

    sale,

    scan,

    scanFromCamera: (code: string): Promise<ScanOutcome> => {
      return cameraOutcome(
        (work, report) => run('camera', work, report),
        () => addByCode(code, true),
      );
    },

    /** Douchette, hors du champ de saisie : même ajout qu'un code tapé puis validé. */
    scanFromScanner: (code: string): void => {
      void run('scan', () => addByCode(productCode(code) ?? code));
    },

    selected,

    setEntry: (value: string): void => {
      (cashMode ? setAmount : setScan)(value.slice(0, cashMode ? 14 : loyaltyBarcodeLength));
    },

    setMethod,

    setPanel,

    startPayment: (): void => {
      setPanel('payment');
      entryRef.current?.focus();
    },

    stationPrinter,

    toggleHistory: (): void => {
      if (panel === 'history') {
        setPanel(null);
        return;
      }

      void run('history', async () => {
        const recentSales = await api.recent();
        setRecent(recentSales.items);
        setPanel('history');
      });
    },

    togglePanel: (next: Exclude<Panel, null>): void => {
      setPanel(panel === next ? null : next);
    },

    weigh: (grams: number): void => {
      if (!weighing) return;
      void run('weigh', () => addWeight(weighing, grams));
    },

    weighing,

    weighingError: setError,
  };
}
