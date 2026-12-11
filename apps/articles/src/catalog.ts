import { Injectable } from '@nestjs/common';

import type { Article, ArticleCreate, ArticlePatch } from '@checkoff/contracts';
import {
  article as articleSchema,
  DomainError,
  gencodVariants,
  productPhoto,
  stock as stockSchema,
} from '@checkoff/contracts';
import type { Queryable } from '@checkoff/infra';
import { Database, productColumns } from '@checkoff/infra';
import { ServiceClient, SharedRedis } from '@checkoff/service';

export const catalogColumns = productColumns + ', source, image_url AS "imageUrl"';

// La photo vient de la fiche Open Food Facts enregistrée, jamais du client.
export function photoOf(details: null | Record<string, unknown>): null | string {
  for (const field of ['image_front_small_url', 'image_front_url']) {
    const photo = productPhoto.safeParse(details?.[field]);
    if (photo.success) return photo.data;
  }

  return null;
}

export async function lockCatalogGencod(tx: Queryable, gencod: string): Promise<void> {
  const [code, alternate] = gencodVariants(gencod);
  const sharedCode = code.length < alternate.length ? alternate : code;
  await tx.query('SELECT pg_advisory_xact_lock(520424, hashtext($1))', [sharedCode]);
}

export async function findCatalogArticle(
  db: Queryable,
  gencod: string,
): Promise<Article | undefined> {
  const {
    rows: [article],
  } = await db.query<Article>(
    `SELECT ${catalogColumns} FROM catalog WHERE gencod IN ($1,$2)
     ORDER BY (gencod=$1) DESC LIMIT 1`,
    gencodVariants(gencod),
  );
  return article;
}

/** Appels du service articles vers le service stock. */
@Injectable()
export class StockClient {
  private readonly client = ServiceClient.fromEnv('stock', 'STOCK_URL');

  /** Stock initial à zéro, idempotent : appelé avant de valider la création de l'article. */
  init(gencod: string) {
    return this.client.call(stockSchema, `/internal/stock/${gencod}`, { method: 'POST' });
  }

  /** Retrait du stock, idempotent : appelé avant de valider la suppression de l'article. */
  async remove(gencod: string): Promise<void> {
    await this.client.send(`/internal/stock/${gencod}`, { method: 'DELETE' });
  }
}

/**
 * Base articles du magasin. Seul ce service lit et écrit catalog et catalog_revision ; les fiches
 * lues sont mises en cache dans Redis sous une clé qui contient la révision du catalogue.
 */
@Injectable()
export class CatalogService {
  constructor(
    private readonly db: Database,
    private readonly redis: SharedRedis,
    private readonly stock: StockClient,
  ) {}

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
        `INSERT INTO catalog (gencod,name,brand,category,unit_price_cents,vat_rate_bps,source,image_url,sold_by_weight)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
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
          product.soldByWeight ?? false,
        ],
      );
      if (!article) throw new Error('Article was not created.');

      await tx.query('UPDATE catalog_revision SET revision=revision+1');
      // Le stock est créé avant la validation : si le service stock ne répond pas, rien n'est créé.
      await this.stock.init(product.gencod);
      return article;
    });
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
    const {
      rows: [product],
    } = await this.db.pool.query<Article>(`SELECT ${catalogColumns} FROM catalog WHERE gencod=$1`, [
      gencod,
    ]);
    if (!product) throw new DomainError(404, 'article_not_found', 'Article inconnu.');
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

  async list(after = '') {
    const { rows } = await this.db.pool.query<Article>(
      `SELECT ${catalogColumns} FROM catalog WHERE gencod > $1 ORDER BY gencod LIMIT 101`,
      [after],
    );
    return { items: rows.slice(0, 100), nextAfter: rows[100] ? (rows[99]?.gencod ?? null) : null };
  }

  /**
   * Suppression par l'administrateur. Le stock est retiré avant la validation : si le service
   * stock ne répond pas, l'article reste en base et la suppression peut être relancée. Les ventes
   * passées gardent leurs lignes figées ; un panier ouvert qui le contient ne pourra plus être
   * encaissé faute de stock.
   */
  async remove(gencod: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await lockCatalogGencod(tx, gencod);
      const { rowCount } = await tx.query('DELETE FROM catalog WHERE gencod=$1', [gencod]);
      if (!rowCount) throw new DomainError(404, 'article_not_found', 'Article inconnu.');
      await tx.query('UPDATE catalog_revision SET revision=revision+1');
      await this.stock.remove(gencod);
    });
  }

  /**
   * Modification d'une fiche. Avec `expected`, l'UPDATE ne touche la ligne que si elle est encore
   * celle que l'écran a affichée : deux gérants qui modifient la même fiche en même temps ne
   * s'écrasent pas, le second reçoit 409 article_changed et rien n'est enregistré.
   */
  async update(gencod: string, { expected, ...patch }: ArticlePatch): Promise<Article> {
    return this.db.transaction(async (tx) => {
      const {
        rows: [updated],
      } = await tx.query<Article>(
        `UPDATE catalog SET name=coalesce($2,name), brand=coalesce($3,brand), category=coalesce($4,category),
          unit_price_cents=coalesce($5,unit_price_cents), vat_rate_bps=coalesce($6,vat_rate_bps),
          sold_by_weight=coalesce($7,sold_by_weight)
          WHERE gencod=$1 AND ($8::boolean IS NOT TRUE OR (
            name=$9 AND brand=$10 AND category=$11 AND unit_price_cents IS NOT DISTINCT FROM $12
            AND vat_rate_bps IS NOT DISTINCT FROM $13 AND sold_by_weight=$14))
          RETURNING ${catalogColumns}`,
        [
          gencod,
          patch.name,
          patch.brand,
          patch.category,
          patch.unitPriceCents,
          patch.vatRateBps,
          patch.soldByWeight,
          expected !== undefined,
          expected?.name,
          expected?.brand,
          expected?.category,
          expected?.unitPriceCents,
          expected?.vatRateBps,
          expected?.soldByWeight,
        ],
      );
      if (!updated) {
        const {
          rows: [exists],
        } = await tx.query<{ found: number }>('SELECT 1 AS found FROM catalog WHERE gencod=$1', [
          gencod,
        ]);
        if (!exists) throw new DomainError(404, 'article_not_found', 'Article inconnu.');
        throw new DomainError(
          409,
          'article_changed',
          'La fiche a été modifiée par quelqu’un d’autre pendant la saisie. Recharge-la, vérifie puis enregistre à nouveau.',
        );
      }
      await tx.query('UPDATE catalog_revision SET revision=revision+1');
      return updated;
    });
  }
}
