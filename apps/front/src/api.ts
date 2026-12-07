import type { z } from 'zod';

import type {
  Article,
  ArticleConfiguration,
  BillingDetails,
  DocumentType,
  PaymentInput,
} from '@checkoff/contracts';
import {
  article,
  delivery,
  errorEnvelope,
  importedArticle,
  invoice,
  loyaltyResult,
  page,
  sale,
  saleSummary,
  session,
  stock,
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
  return { json, response };
}

export function login(username: string, password: string) {
  return http().json(session, '/auth/login', 'POST', { password, username });
}

const checkout = (id: string) => '/checkouts/' + encodeURIComponent(id);
const document = (id: string, type: DocumentType) => checkout(id) + '/documents/' + type;

export function checkoutApi(token: string) {
  const { json, response } = http(token);
  return {
    articles: async () => {
      const items = [];
      let cursor: null | string = null;
      do {
        const result: { items: Article[]; nextAfter: null | string } = await json(
          page(article),
          '/articles' + (cursor ? '?after=' + encodeURIComponent(cursor) : ''),
        );
        items.push(...result.items);
        cursor = result.nextAfter;
      } while (cursor);
      return items;
    },
    configureArticle: (gencod: string, input: ArticleConfiguration) =>
      json(article, '/articles/' + encodeURIComponent(gencod) + '/configuration', 'PUT', input),
    create: () => json(sale, '/checkouts', 'POST'),
    createCard: (code: string, email: string) =>
      json(loyaltyResult, '/loyalty-cards', 'POST', { code, email }),
    find: (id: string) => json(sale, checkout(id)),
    getArticle: (code: string) => json(article, '/articles/' + encodeURIComponent(code)),
    importArticle: (gencod: string) =>
      json(importedArticle, '/articles/import', 'POST', { gencod }),
    issue: (id: string, body: BillingDetails) =>
      json(invoice, checkout(id) + '/invoice', 'PUT', body),
    line: (id: string, code: string, quantity: number) =>
      json(sale, checkout(id) + '/lines/' + encodeURIComponent(code), 'PUT', { quantity }),
    link: (id: string, code: null | string) =>
      json(sale, checkout(id) + '/loyalty-card', 'PUT', { code }),
    logout: () => response('/auth/logout', 'POST'),
    pay: (id: string, body: PaymentInput) => json(sale, checkout(id) + '/finalize', 'POST', body),
    pdf: async (id: string, type: DocumentType) => {
      const file = await response(document(id, type), 'GET');
      return file.blob();
    },
    queue: (id: string, type: DocumentType) =>
      json(delivery, document(id, type) + '/email', 'POST'),
    recent: () => json(page(saleSummary), '/checkouts'),
    removeLine: (id: string, code: string) =>
      json(sale, checkout(id) + '/lines/' + encodeURIComponent(code), 'DELETE'),
    status: (id: string, type: DocumentType) => json(delivery, document(id, type) + '/email'),
    stock: (gencod: string) => json(stock, '/stock/' + encodeURIComponent(gencod)),
  };
}
