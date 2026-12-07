import { describe, expect, it } from 'vitest';

import type { ArticleConfiguration } from '@checkoff/contracts';
import { configureArticle, DomainError } from '@checkoff/contracts';
import type { Database, Queryable } from '@checkoff/infra';

import { CatalogService } from './catalog.js';
import type { SharedRedis } from './redis.js';

const gencod = '0012345678901';
const configuration: ArticleConfiguration = {
  expectedOnHand: 3,
  onHand: 12,
  unitPriceCents: 345,
  vatRateBps: 550,
};

function service(onHand: null | number) {
  const statements: string[] = [];
  const tx = {
    query: (sql: string) => {
      statements.push(sql);
      if (sql.startsWith('SELECT on_hand'))
        return Promise.resolve({ rowCount: 1, rows: onHand === null ? [] : [{ onHand }] });
      if (sql.startsWith('UPDATE catalog SET'))
        return Promise.resolve({ rowCount: 1, rows: [{ gencod, name: 'Produit' }] });
      return Promise.resolve({ rowCount: 1, rows: [] });
    },
  } as unknown as Queryable;
  const db = { transaction: <T>(run: (client: Queryable) => Promise<T>) => run(tx) };
  return {
    catalog: new CatalogService(db as unknown as Database, {} as SharedRedis),
    statements,
  };
}

describe('configuration d’un article', () => {
  it('exige le stock affiché lors de la saisie', () => {
    const { expectedOnHand: _, ...withoutExpected } = configuration;
    expect(configureArticle.safeParse(withoutExpected).success).toBe(false);
  });

  it('verrouille le stock puis enregistre le prix et la quantité s’il n’a pas changé', async () => {
    const { catalog, statements } = service(3);
    await catalog.configure(gencod, configuration);
    expect(statements[0]).toContain('FOR UPDATE');
    expect(statements.some((sql) => sql.startsWith('UPDATE inventory'))).toBe(true);
  });

  it('refuse d’écraser un stock modifié par une vente pendant la saisie', async () => {
    const { catalog, statements } = service(2);
    const error = await catalog.configure(gencod, configuration).catch((error_: unknown) => error_);
    expect(error).toBeInstanceOf(DomainError);
    expect(error).toMatchObject({ code: 'stock_changed', status: 409 });
    expect((error as DomainError).message).toContain('maintenant de 2');
    expect(statements.some((sql) => sql.startsWith('UPDATE'))).toBe(false);
  });

  it('signale un article inconnu', async () => {
    const { catalog } = service(null);
    await expect(catalog.configure(gencod, configuration)).rejects.toMatchObject({ status: 404 });
  });
});
