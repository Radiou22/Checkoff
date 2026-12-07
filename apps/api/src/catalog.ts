import { Injectable } from '@nestjs/common';

import type {
  Article,
  ArticleConfiguration,
  ArticleCreate,
  PricedArticle,
} from '@checkoff/contracts';
import {
  article as articleSchema,
  DomainError,
  gencodVariants,
  productPhoto,
} from '@checkoff/contracts';
import type { Queryable } from '@checkoff/infra';
import { Database, productColumns } from '@checkoff/infra';

import { SharedRedis } from './redis.js';

export const catalogColumns = productColumns + ', source, image_url AS "imageUrl"';

// La photo vient de la fiche Open Food Facts enregistrée, jamais du client.
export function photoOf(details: null | Record<string, unknown>): null | string {
  for (const field of ['image_front_small_url', 'image_front_url']) {
    const photo = productPhoto.safeParse(details?.[field]);
    if (photo.success) return photo.data;
  }

  return null;
}

function stockChanged(onHand: number): DomainError {
  return new DomainError(
    409,
    'stock_changed',
    `Le stock a changé pendant la saisie : il est maintenant de ${onHand}. Vérifie la quantité puis enregistre à nouveau.`,
  );
}

export async function articleFor(db: Queryable, gencod: string): Promise<Article> {
  const {
    rows: [article],
  } = await db.query<Article>(`SELECT ${catalogColumns} FROM catalog WHERE gencod=$1`, [gencod]);
  if (!article) throw new DomainError(404, 'article_not_found', 'Article inconnu.');
  return article;
}

export async function lockCatalogGencod(tx: Queryable, gencod: string): Promise<void> {
  const [code, alternate] = gencodVariants(gencod);
  const sharedCode = code.length < alternate.length ? alternate : code;
  await tx.query('SELECT pg_advisory_xact_lock(520424, hashtext($1))', [sharedCode]);
}

async function findCatalogArticle(db: Queryable, gencod: string): Promise<Article | undefined> {
  const {
    rows: [article],
  } = await db.query<Article>(
    `SELECT ${catalogColumns} FROM catalog WHERE gencod IN ($1,$2)
     ORDER BY (gencod=$1) DESC LIMIT 1`,
    gencodVariants(gencod),
  );
  return article;
}

@Injectable()
export class CatalogService {
  constructor(
    private readonly db: Database,
    private readonly redis: SharedRedis,
  ) {}

  async configure(gencod: string, input: ArticleConfiguration): Promise<Article> {
    return this.db.transaction(async (tx) => {
      const {
        rows: [stock],
      } = await tx.query<{ onHand: number }>(
        'SELECT on_hand AS "onHand" FROM inventory WHERE gencod=$1 FOR UPDATE',
        [gencod],
      );
      if (!stock) throw new DomainError(404, 'article_not_found', 'Article inconnu.');
      if (stock.onHand !== input.expectedOnHand) throw stockChanged(stock.onHand);
      const {
        rows: [article],
      } = await tx.query<Article>(
        `UPDATE catalog SET unit_price_cents=$2, vat_rate_bps=$3 WHERE gencod=$1 RETURNING ${catalogColumns}`,
        [gencod, input.unitPriceCents, input.vatRateBps],
      );
      if (!article) throw new DomainError(404, 'article_not_found', 'Article inconnu.');
      await tx.query('UPDATE inventory SET on_hand=$2 WHERE gencod=$1', [gencod, input.onHand]);
      await tx.query('UPDATE catalog_revision SET revision=revision+1');
      return article;
    });
  }

  async create(product: ArticleCreate): Promise<Article> {
    return this.db.transaction(async (tx) => {
      await lockCatalogGencod(tx, product.gencod);
      const existing = await findCatalogArticle(tx, product.gencod);
      if (existing) throw new DomainError(409, 'article_exists', 'Ce GENCOD est déjà utilisé.');

      let source: Article['source'] = null;
      let imageUrl: null | string = null;
      if (product.useOpenFoodFacts) {
        const {
          rows: [reference],
        } = await tx.query<{ details: null | Record<string, unknown> }>(
          `SELECT details FROM open_food_facts WHERE gencod IN ($1,$2)
           ORDER BY fetched_at DESC NULLS LAST LIMIT 1`,
          gencodVariants(product.gencod),
        );
        if (!reference) {
          throw new DomainError(
            409,
            'article_reference_missing',
            'Recherche à nouveau la fiche Open Food Facts avant de l’enregistrer.',
          );
        }

        source = 'openfoodfacts';
        imageUrl = photoOf(reference.details);
      }

      const {
        rows: [article],
      } = await tx.query<Article>(
        `INSERT INTO catalog (gencod,name,brand,category,unit_price_cents,vat_rate_bps,source,image_url)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        RETURNING ${catalogColumns}`,
        [
          product.gencod,
          product.name,
          product.brand,
          product.category,
          product.unitPriceCents,
          product.vatRateBps,
          source,
          imageUrl,
        ],
      );
      if (!article) throw new Error('Article was not created.');

      await tx.query('INSERT INTO inventory (gencod, on_hand) VALUES ($1,0)', [product.gencod]);
      await tx.query('UPDATE catalog_revision SET revision=revision+1');
      return article;
    });
  }

  async createCard(code: string, email: string) {
    const { rowCount } = await this.db.pool.query(
      'INSERT INTO loyalty_cards (code,email) VALUES ($1,$2) ON CONFLICT (code) DO NOTHING',
      [code, email],
    );
    if (!rowCount) throw new DomainError(409, 'loyalty_card_exists', 'Cette carte existe déjà.');
    return { code };
  }

  async deleteCard(code: string): Promise<void> {
    await this.db.pool.query('DELETE FROM loyalty_cards WHERE code=$1', [code]);
  }

  async find(gencod: string): Promise<Article> {
    const {
      rows: [row],
    } = await this.db.pool.query<{ revision: string }>('SELECT revision FROM catalog_revision');
    const key = `checkoff:catalog:${row?.revision ?? '0'}:${gencod}`;
    const cached = await this.redis.client.get(key).catch(() => null);
    if (cached) {
      const parsed = articleSchema.safeParse(JSON.parse(cached));
      if (parsed.success) return parsed.data;
    }
    const product = await articleFor(this.db.pool, gencod);
    await this.redis.client.set(key, JSON.stringify(product), 'EX', 300).catch(() => null);
    return product;
  }

  async findScanned(gencod: string): Promise<Article> {
    const article = await findCatalogArticle(this.db.pool, gencod);
    if (!article) {
      throw new DomainError(404, 'article_not_found', 'Ce GENCOD est absent de la base articles.');
    }

    return article;
  }

  async inventory(after = '') {
    const { rows } = await this.db.pool.query<StockResult>(
      `SELECT ${stockColumns} FROM inventory WHERE gencod>$1 ORDER BY gencod LIMIT 101`,
      [after],
    );
    return pageOf(rows);
  }

  async list(after = '') {
    const { rows } = await this.db.pool.query<Article>(
      `SELECT ${catalogColumns} FROM catalog WHERE gencod > $1 ORDER BY gencod LIMIT 101`,
      [after],
    );
    return pageOf(rows);
  }

  async setStock(gencod: string, onHand: number, expectedOnHand: number) {
    const {
      rows: [stock],
    } = await this.db.pool.query<StockResult>(
      `UPDATE inventory SET on_hand=$2 WHERE gencod=$1 AND on_hand=$3
       RETURNING ${stockColumns}`,
      [gencod, onHand, expectedOnHand],
    );
    if (stock) return stock;

    const current = await this.stock(gencod);
    throw stockChanged(current.onHand);
  }

  async stock(gencod: string) {
    const {
      rows: [result],
    } = await this.db.pool.query<StockResult>(
      `SELECT ${stockColumns} FROM inventory WHERE gencod=$1`,
      [gencod],
    );
    if (!result) throw new DomainError(404, 'article_not_found', 'Article inconnu.');
    return result;
  }

  async update(gencod: string, patch: Partial<Omit<PricedArticle, 'gencod'>>): Promise<Article> {
    return this.db.transaction(async (tx) => {
      const {
        rows: [updated],
      } = await tx.query<Article>(
        `UPDATE catalog SET name=coalesce($2,name), brand=coalesce($3,brand), category=coalesce($4,category),
          unit_price_cents=coalesce($5,unit_price_cents), vat_rate_bps=coalesce($6,vat_rate_bps) WHERE gencod=$1
          RETURNING ${catalogColumns}`,
        [gencod, patch.name, patch.brand, patch.category, patch.unitPriceCents, patch.vatRateBps],
      );
      if (!updated) throw new DomainError(404, 'article_not_found', 'Article inconnu.');
      await tx.query('UPDATE catalog_revision SET revision=revision+1');
      return updated;
    });
  }

  async updateCard(code: string, email: string) {
    const result = await this.db.pool.query('UPDATE loyalty_cards SET email=$2 WHERE code=$1', [
      code,
      email,
    ]);
    if (!result.rowCount)
      throw new DomainError(404, 'loyalty_card_not_found', 'Carte de fidélité inconnue.');
    return { code };
  }
}

export interface StockResult {
  available: number;
  gencod: string;
  onHand: number;
  reserved: 0;
}
const stockColumns = 'gencod, on_hand AS "onHand", 0 AS reserved, on_hand AS available';

function pageOf<T extends { gencod: string }>(rows: T[]) {
  return { items: rows.slice(0, 100), nextAfter: rows[100] ? (rows[99]?.gencod ?? null) : null };
}
