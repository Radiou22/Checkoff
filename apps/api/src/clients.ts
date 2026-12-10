import { Injectable } from '@nestjs/common';

import type { ArticleCreate, PricedArticle, User, UserUpdate } from '@checkoff/contracts';
import {
  article,
  articlePreview,
  importedArticle,
  page,
  paymentAttempt,
  session,
  stock,
  user,
} from '@checkoff/contracts';
import { ServiceClient } from '@checkoff/service';

type Lines = { gencod: string; quantity: number }[];

function query(after?: string): string {
  return after ? `?${new URLSearchParams({ after }).toString()}` : '';
}

/** Comptes et sessions : le service users vérifie chaque jeton présenté à l'API. */
@Injectable()
export class UsersClient {
  private readonly client = ServiceClient.fromEnv('users', 'USERS_URL');

  create(input: { password: string; role: User['role']; username: string }) {
    return this.client.call(user, '/internal/users', { body: input, method: 'POST' });
  }

  async end(sessionId: string): Promise<void> {
    await this.client.send(`/internal/sessions/${sessionId}`, { method: 'DELETE' });
  }

  find(id: string) {
    return this.client.call(user, `/internal/users/${id}`);
  }

  list(after?: string) {
    return this.client.call(page(user), `/internal/users${query(after)}`);
  }

  login(ip: string, input: { password: string; username: string }) {
    return this.client.call(session, '/internal/sessions', {
      body: { ...input, ip },
      method: 'POST',
    });
  }

  async remove(id: string): Promise<void> {
    await this.client.send(`/internal/users/${id}`, { method: 'DELETE' });
  }

  update(id: string, changes: UserUpdate) {
    return this.client.call(user, `/internal/users/${id}`, { body: changes, method: 'PATCH' });
  }
}

/** Base articles et fiches Open Food Facts. */
@Injectable()
export class ArticlesClient {
  private readonly client = ServiceClient.fromEnv('articles', 'ARTICLES_URL');

  create(product: ArticleCreate) {
    return this.client.call(article, '/internal/articles', { body: product, method: 'POST' });
  }

  find(gencod: string) {
    return this.client.call(article, `/internal/articles/${gencod}`);
  }

  import(gencod: string) {
    return this.client.call(importedArticle, '/internal/articles/import', {
      body: { gencod },
      method: 'POST',
    });
  }

  list(after?: string) {
    return this.client.call(page(article), `/internal/articles${query(after)}`);
  }

  preview(gencod: string) {
    return this.client.call(articlePreview, `/internal/articles/${gencod}/preview`);
  }

  async remove(gencod: string): Promise<void> {
    await this.client.send(`/internal/articles/${gencod}`, { method: 'DELETE' });
  }

  scan(gencod: string) {
    return this.client.call(article, '/internal/articles/scan', {
      body: { gencod },
      method: 'POST',
    });
  }

  update(gencod: string, patch: Partial<Omit<PricedArticle, 'gencod'>>) {
    return this.client.call(article, `/internal/articles/${gencod}`, {
      body: patch,
      method: 'PATCH',
    });
  }
}

/** Quantités en stock : contrôle avant paiement, puis sortie idempotente des articles vendus. */
@Injectable()
export class StockClient {
  private readonly client = ServiceClient.fromEnv('stock', 'STOCK_URL');

  async available(saleId: string, lines: Lines): Promise<void> {
    await this.client.send('/internal/availability', { body: { lines, saleId }, method: 'POST' });
  }

  async exit(saleId: string, lines: Lines): Promise<void> {
    await this.client.send(`/internal/exits/${saleId}`, { body: { lines }, method: 'PUT' });
  }

  find(gencod: string) {
    return this.client.call(stock, `/internal/stock/${gencod}`);
  }

  list(after?: string) {
    return this.client.call(page(stock), `/internal/stock${query(after)}`);
  }

  set(gencod: string, onHand: number, expectedOnHand: number) {
    return this.client.call(stock, `/internal/stock/${gencod}`, {
      body: { expectedOnHand, onHand },
      method: 'PUT',
    });
  }
}

/** Paiement par carte d'une vente, rejouable, et son annulation quand la vente ne peut pas aboutir. */
@Injectable()
export class PaymentClient {
  private readonly client = ServiceClient.fromEnv('payment', 'PAYMENT_URL');

  /** Paiement par carte, seul mode traité par le service payment. */
  pay(saleId: string, amountCents: number, tenderedCents: number) {
    return this.client.call(paymentAttempt, '/internal/payments', {
      body: { amountCents, saleId, tenderedCents },
      method: 'POST',
    });
  }

  /** Annule le paiement carte accepté de la vente, s'il y en a un ; rejouable. */
  async void(saleId: string): Promise<void> {
    await this.client.send(`/internal/payments/sales/${saleId}/void`, { method: 'POST' });
  }
}
