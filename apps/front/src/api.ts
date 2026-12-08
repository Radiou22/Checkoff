import type { z } from 'zod';

import type {
  ArticleCreate,
  BillingDetails,
  DocumentType,
  PaymentInput,
  PricedArticle,
  StoreUpdate,
} from '@checkoff/contracts';
import {
  article,
  articlePreview,
  delivery,
  errorEnvelope,
  invoice,
  loyaltyResult,
  page,
  registerClosed,
  sale,
  saleSummary,
  session,
  stock,
  storeProfile,
} from '@checkoff/contracts';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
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

const checkout = (id: string) => '/checkouts/' + encodeURIComponent(id);
const document = (id: string, type: DocumentType) => checkout(id) + '/documents/' + type;

export function checkoutApi(token: string) {
  const { all, json, response } = http(token);
  return {
    articles: () => all(article, '/articles'),
    closeRegister: () => json(registerClosed, '/registers/close', 'POST'),
    create: () => json(sale, '/checkouts', 'POST'),
    createArticle: (input: ArticleCreate) => json(article, '/articles', 'POST', input),
    createCard: (code: string, email: string) =>
      json(loyaltyResult, '/loyalty-cards', 'POST', { code, email }),
    deleteArticle: async (gencod: string) => {
      await response('/articles/' + encodeURIComponent(gencod), 'DELETE');
    },
    find: (id: string) => json(sale, checkout(id)),
    inventory: () => all(stock, '/stock'),
    issue: (id: string, body: BillingDetails) =>
      json(invoice, checkout(id) + '/invoice', 'PUT', body),
    line: (id: string, code: string, quantity: number) =>
      json(sale, checkout(id) + '/lines/' + encodeURIComponent(code), 'PUT', { quantity }),
    link: (id: string, code: null | string) =>
      json(sale, checkout(id) + '/loyalty-card', 'PUT', { code }),
    pay: (id: string, body: PaymentInput) => json(sale, checkout(id) + '/finalize', 'POST', body),
    pdf: async (id: string, type: DocumentType) => {
      const file = await response(document(id, type), 'GET');
      return file.blob();
    },
    previewArticle: (gencod: string) =>
      json(articlePreview, `/articles/${encodeURIComponent(gencod)}/preview`),
    queue: (id: string, type: DocumentType) =>
      json(delivery, document(id, type) + '/email', 'POST'),
    recent: () => json(page(saleSummary), '/checkouts'),
    removeLine: (id: string, code: string) =>
      json(sale, checkout(id) + '/lines/' + encodeURIComponent(code), 'DELETE'),
    scanArticle: (gencod: string) => json(article, '/articles/scan', 'POST', { gencod }),
    setStock: (gencod: string, onHand: number, expectedOnHand: number) =>
      json(stock, '/stock/' + encodeURIComponent(gencod), 'PUT', { expectedOnHand, onHand }),
    status: (id: string, type: DocumentType) => json(delivery, document(id, type) + '/email'),
    stock: (gencod: string) => json(stock, '/stock/' + encodeURIComponent(gencod)),
    store: () => json(storeProfile, '/store'),
    updateArticle: (gencod: string, input: Partial<Omit<PricedArticle, 'gencod'>>) =>
      json(article, '/articles/' + encodeURIComponent(gencod), 'PATCH', input),
    updateStore: (input: StoreUpdate) => json(storeProfile, '/store', 'PUT', input),
  };
}
