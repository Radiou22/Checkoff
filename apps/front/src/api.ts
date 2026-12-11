import type { z } from 'zod';

import type {
  ArticleCreate,
  ArticlePatch,
  BillingDetails,
  DocumentType,
  LiveEvent,
  LoyaltyInput,
  PaymentInput,
  ScaleReading,
  StoreUpdate,
  UserInput,
  UserUpdate,
} from '@checkoff/contracts';
import {
  article,
  articlePreview,
  delivery,
  errorEnvelope,
  invoice,
  liveEvent,
  loyaltyCard,
  loyaltyResult,
  page,
  registerClosed,
  sale,
  saleSummary,
  scaleReading,
  session,
  stock,
  storeProfile,
  user,
} from '@checkoff/contracts';

export function downloadPdf(file: Blob, filename: string): void {
  const url = URL.createObjectURL(file);
  const link = globalThis.document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();

  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 30_000);
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

function http(token?: string) {
  async function response(path: string, method: string, body?: unknown): Promise<Response> {
    const headers = new Headers();
    if (token) headers.set('Authorization', 'Bearer ' + token);
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    const result = await fetch('/api' + path, {
      body: body === undefined ? undefined : JSON.stringify(body),
      headers,
      method,
      signal: AbortSignal.timeout(12_000),
    });
    if (!result.ok) {
      const parsed = errorEnvelope.safeParse(await result.json().catch(() => null));
      throw new ApiError(
        result.status,
        parsed.success ? parsed.data.error.message : 'La requête n’a pas abouti.',
        parsed.success ? parsed.data.error.code : undefined,
      );
    }
    return result;
  }

  async function json<S extends z.ZodType>(
    schema: S,
    path: string,
    method = 'GET',
    body?: unknown,
  ): Promise<z.output<S>> {
    const result = await response(path, method, body);
    return schema.parse(await result.json());
  }

  async function all<S extends z.ZodType>(schema: S, path: string): Promise<z.output<S>[]> {
    const items: z.output<S>[] = [];
    let cursor: null | string = null;

    do {
      const current: { items: z.output<S>[]; nextAfter: null | string } = await json(
        page(schema),
        path + (cursor ? '?after=' + encodeURIComponent(cursor) : ''),
      );
      items.push(...current.items);
      cursor = current.nextAfter;
    } while (cursor);

    return items;
  }

  return { all, json, response };
}

export function login(username: string, password: string) {
  return http().json(session, '/auth/login', 'POST', { password, username });
}

const card = (code: string) => '/loyalty-cards/' + encodeURIComponent(code);
const account = (id: string) => '/users/' + encodeURIComponent(id);
const checkout = (id: string) => '/checkouts/' + encodeURIComponent(id);
const document = (id: string, type: DocumentType) => checkout(id) + '/documents/' + type;

function decode<T>(block: string, schema: z.ZodType<T>): null | T {
  const data = block
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trimStart())
    .join('\n');
  if (!data) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(data));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Découpe le texte reçu en messages SSE (séparés par une ligne vide). Les commentaires de
 * maintien de connexion et les évènements inconnus sont ignorés ; le reste incomplet est rendu
 * pour être complété par la suite du flux.
 */
export function readEvents(buffer: string): { events: LiveEvent[]; rest: string } {
  return readMessages(buffer, liveEvent);
}

function readMessages<T>(buffer: string, schema: z.ZodType<T>): { events: T[]; rest: string } {
  const blocks = buffer.replaceAll('\r\n', '\n').split('\n\n');
  const rest = blocks.pop() ?? '';
  const events = blocks.map((block) => decode(block, schema)).filter((event) => event !== null);
  return { events, rest };
}

/** Lit un flux SSE jusqu'à sa fin, message par message. Sans jeton, aucun en-tête Authorization. */
async function stream<T>(
  token: null | string,
  path: string,
  schema: z.ZodType<T>,
  onMessage: (message: T) => void,
  signal: AbortSignal,
  unavailable: string,
): Promise<void> {
  const headers: Record<string, string> = { Accept: 'text/event-stream' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const result = await fetch(path, { headers, signal });
  if (!result.ok || !result.body) throw new ApiError(result.status, unavailable);
  const reader = result.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    const read = readMessages(buffer + value, schema);
    buffer = read.rest;
    for (const message of read.events) onMessage(message);
  }
}

/**
 * Balance trackpad du Mac de la caisse, lue en direct sur ce poste (127.0.0.1) et non par le
 * serveur : la pesée marche aussi quand Checkoff est servi en ligne. Le service local n'accepte
 * que les sites de caisse autorisés (SCALE_ORIGINS) et ne reçoit jamais le jeton de session.
 */
export const scaleUrl = 'http://127.0.0.1:5899/scale/events';

export async function readScale(
  onReading: (reading: ScaleReading) => void,
  signal: AbortSignal,
  token: null | string = null,
): Promise<void> {
  const unavailable = 'La balance trackpad n’est pas lancée sur ce Mac.';
  try {
    await stream(null, scaleUrl, scaleReading, onReading, signal, unavailable);
  } catch (error) {
    // Safari refuse qu'une page HTTPS lise http://127.0.0.1. En local seulement, la caisse et la
    // balance sont sur le même Mac : la passerelle relaie alors la balance. En ligne, ce relais
    // lirait le trackpad du serveur et non celui de la caisse : il n'est jamais utilisé.
    const local = ['127.0.0.1', 'localhost'].includes(globalThis.location.hostname);
    if (!(error instanceof TypeError) || !local || !token || signal.aborted) throw error;
    await stream(token, '/scale/events', scaleReading, onReading, signal, unavailable);
  }
}

/**
 * Imprimante de tickets du poste de caisse (tools/receipt-printer), jointe en direct sur ce poste
 * comme la balance : l'impression marche aussi quand Checkoff est servi en ligne. Le service
 * local n'accepte que les sites de caisse autorisés et ne reçoit jamais le jeton de session.
 */
export const printerUrl = 'http://127.0.0.1:5898/printer/print';

export async function sendToPrinter(ticket: Blob, token: string): Promise<void> {
  const unavailable = 'Imprimante de tickets injoignable sur ce poste.';
  const post = (url: string, authorization?: string) =>
    fetch(url, {
      body: ticket,
      headers: {
        'Content-Type': 'application/octet-stream',
        ...(authorization && { Authorization: 'Bearer ' + authorization }),
      },
      method: 'POST',
      signal: AbortSignal.timeout(8000),
    });
  let result: Response;
  try {
    result = await post(printerUrl);
  } catch (error) {
    // Safari refuse qu'une page HTTPS joigne http://127.0.0.1. En local seulement, la caisse et
    // l'imprimante sont sur le même poste : la passerelle relaie alors le ticket.
    const local = ['127.0.0.1', 'localhost'].includes(globalThis.location.hostname);
    if (!(error instanceof TypeError) || !local) throw new Error(unavailable);
    result = await post('/printer/print', token).catch(() => {
      throw new Error(unavailable);
    });
  }
  if (result.status === 502) throw new Error('L’imprimante n’a pas pu imprimer le ticket.');
  if (!result.ok) throw new Error(unavailable);
}

/**
 * Flux SSE des évènements temps réel. Lu avec fetch plutôt qu'EventSource : le jeton part dans
 * l'en-tête Authorization, jamais dans l'URL (journaux, historique). Se termine avec le flux.
 */
function events(
  token: string,
  onEvent: (event: LiveEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  return stream(
    token,
    '/api/events',
    liveEvent,
    onEvent,
    signal,
    'Le suivi en temps réel est indisponible.',
  );
}

export function checkoutApi(token: string) {
  const { all, json, response } = http(token);
  return {
    accounts: () => all(user, '/users'),
    articles: () => all(article, '/articles'),
    cardPdf: async (code: string) => {
      const file = await response(
        '/loyalty-cards/' + encodeURIComponent(code) + '/document',
        'GET',
      );
      return file.blob();
    },
    cards: () => all(loyaltyCard, '/loyalty-cards'),
    closeRegister: () => json(registerClosed, '/registers/close', 'POST'),
    create: () => json(sale, '/checkouts', 'POST'),
    createAccount: (input: UserInput) => json(user, '/users', 'POST', input),
    createArticle: (input: ArticleCreate) => json(article, '/articles', 'POST', input),
    createCard: (input: LoyaltyInput) => json(loyaltyResult, '/loyalty-cards', 'POST', input),
    deleteAccount: async (id: string) => {
      await response(account(id), 'DELETE');
    },
    deleteArticle: async (gencod: string) => {
      await response('/articles/' + encodeURIComponent(gencod), 'DELETE');
    },
    deleteCard: async (code: string) => {
      await response(card(code), 'DELETE');
    },
    events: (onEvent: (event: LiveEvent) => void, signal: AbortSignal) =>
      events(token, onEvent, signal),
    find: (id: string) => json(sale, checkout(id)),
    inventory: () => all(stock, '/stock'),
    issue: (id: string, body: BillingDetails) =>
      json(invoice, checkout(id) + '/invoice', 'PUT', body),
    line: (id: string, code: string, quantity: number) =>
      json(sale, checkout(id) + '/lines/' + encodeURIComponent(code), 'PUT', { quantity }),
    link: (id: string, code: null | string) =>
      json(sale, checkout(id) + '/loyalty-card', 'PUT', { code }),
    logout: async () => {
      await response('/auth/logout', 'POST');
    },
    pay: (id: string, body: PaymentInput) => json(sale, checkout(id) + '/finalize', 'POST', body),
    pdf: async (id: string, type: DocumentType) => {
      const file = await response(document(id, type), 'GET');
      return file.blob();
    },
    previewArticle: (gencod: string) =>
      json(articlePreview, `/articles/${encodeURIComponent(gencod)}/preview`),
    /** Ticket ESC/POS de la vente, envoyé à l'imprimante thermique du poste. */
    print: async (id: string) => {
      const ticket = await response(checkout(id) + '/documents/ticket/escpos', 'GET');
      await sendToPrinter(await ticket.blob(), token);
    },
    queue: (id: string, type: DocumentType, recipientEmail?: string) =>
      json(delivery, document(id, type) + '/email', 'POST', { recipientEmail }),
    recent: () => json(page(saleSummary), '/checkouts'),
    removeLine: (id: string, code: string) =>
      json(sale, checkout(id) + '/lines/' + encodeURIComponent(code), 'DELETE'),
    scale: (onReading: (reading: ScaleReading) => void, signal: AbortSignal) =>
      readScale(onReading, signal, token),
    scanArticle: (gencod: string) => json(article, '/articles/scan', 'POST', { gencod }),
    setStock: (gencod: string, onHand: number, expectedOnHand: number) =>
      json(stock, '/stock/' + encodeURIComponent(gencod), 'PUT', { expectedOnHand, onHand }),
    status: (id: string, type: DocumentType) => json(delivery, document(id, type) + '/email'),
    stock: (gencod: string) => json(stock, '/stock/' + encodeURIComponent(gencod)),
    store: () => json(storeProfile, '/store'),
    updateAccount: (id: string, changes: UserUpdate) => json(user, account(id), 'PATCH', changes),
    updateArticle: (gencod: string, input: ArticlePatch) =>
      json(article, '/articles/' + encodeURIComponent(gencod), 'PATCH', input),
    updateCard: (code: string, input: LoyaltyInput) =>
      json(loyaltyCard, card(code), 'PATCH', input),
    updateStore: (input: StoreUpdate) => json(storeProfile, '/store', 'PUT', input),
  };
}
