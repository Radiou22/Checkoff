import type { OnModuleInit } from '@nestjs/common';
import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';

import type { Article, ArticlePreview, ImportedArticle } from '@checkoff/contracts';
import { DomainError } from '@checkoff/contracts';
import { Database } from '@checkoff/infra';

import { catalogColumns } from './catalog.js';
import { SharedRedis } from './redis.js';

const fields = [
  'code',
  'product_name',
  'product_name_fr',
  'generic_name',
  'generic_name_fr',
  'brands',
  'categories',
  'categories_tags',
  'quantity',
  'ingredients_text',
  'ingredients_text_fr',
  'allergens_tags',
  'traces_tags',
  'labels_tags',
  'nutriments',
  'nutriscore_grade',
  'nova_group',
  'image_front_url',
  'image_front_small_url',
];
const responseSchema = z.object({
  code: z.string().optional(),
  product: z.record(z.string(), z.unknown()).optional(),
  status: z.number(),
});

interface Reference {
  brand: null | string;
  category: null | string;
  details: null | Record<string, unknown>;
  fetchedAt: Date | null;
  name: string;
  quantity: null | string;
}
const referenceColumns = 'name, brand, category, quantity, details, fetched_at AS "fetchedAt"';
const catalogWithInventory = `${catalogColumns}, (SELECT on_hand FROM inventory WHERE gencod=catalog.gencod) AS "onHand"`;
type StockedArticle = Article & { onHand: number };
function shortText(input: unknown): null | string {
  if (typeof input !== 'string') return null;
  return input.replaceAll('\0', '').replaceAll(/\s+/gu, ' ').trim().slice(0, 120).trim() || null;
}

export function decodeProduct(body: unknown, barcode: string): Reference {
  const decoded = responseSchema.safeParse(body);
  if (!decoded.success) {
    throw new DomainError(
      502,
      'openfoodfacts_invalid_response',
      'Open Food Facts a renvoyé une réponse illisible.',
    );
  }
  const { code, product, status } = decoded.data;
  if (status === 0) throw missing();
  if (
    status !== 1 ||
    !product ||
    (code && code.replace(/^0+/u, '') !== barcode.replace(/^0+/u, ''))
  ) {
    throw new DomainError(
      502,
      'openfoodfacts_invalid_response',
      'Open Food Facts a renvoyé une fiche inattendue.',
    );
  }
  const name =
    shortText(product.product_name_fr) ??
    shortText(product.product_name) ??
    shortText(product.generic_name_fr) ??
    shortText(product.generic_name);
  if (!name)
    throw new DomainError(
      422,
      'openfoodfacts_product_incomplete',
      'Cette fiche Open Food Facts n’a pas de nom de produit.',
    );
  const category =
    shortText(
      typeof product.categories === 'string' ? product.categories.split(',').at(-1) : null,
    ) ?? shortText(Array.isArray(product.categories_tags) ? product.categories_tags.at(-1) : null);
  return {
    brand: shortText(product.brands),
    category,
    details: product,
    fetchedAt: new Date(),
    name,
    quantity: shortText(product.quantity),
  };
}

function missing(): DomainError {
  return new DomainError(
    404,
    'openfoodfacts_product_not_found',
    'Aucun produit trouvé pour ce GENCOD dans Open Food Facts.',
  );
}

function articleFromReference(barcode: string, reference: Reference): Article {
  return {
    brand: reference.brand ?? 'Marque non renseignée',
    category: reference.category ?? 'Catégorie non renseignée',
    gencod: barcode,
    name: reference.name,
    source: 'openfoodfacts',
    unitPriceCents: null,
    vatRateBps: null,
  };
}

const rateLimit = `
  local time = redis.call('TIME')
  local ms = time[1]*1000 + math.floor(time[2]/1000)
  redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ms-60000)
  if redis.call('ZCARD', KEYS[1]) >= 15 then return 0 end
  redis.call('ZADD', KEYS[1], ms, ARGV[1])
  redis.call('EXPIRE', KEYS[1], 61)
  return 1
`;

@Injectable()
export class OpenFoodFactsService implements OnModuleInit {
  constructor(
    private readonly db: Database,
    private readonly redis: SharedRedis,
  ) {}

  async import(barcode: string): Promise<ImportedArticle> {
    const {
      rows: [current],
    } = await this.db.pool.query<StockedArticle>(
      `SELECT ${catalogWithInventory} FROM catalog WHERE gencod=$1`,
      [barcode],
    );
    if (current && !current.source) {
      const { onHand, ...article } = current;
      return { article, onHand, reference: null };
    }

    const {
      rows: [cached],
    } = await this.db.pool.query<Reference>(
      `SELECT ${referenceColumns} FROM open_food_facts WHERE gencod=$1`,
      [barcode],
    );
    const fresh = cached?.fetchedAt && Date.now() - cached.fetchedAt.getTime() < 86_400_000;
    const reference = fresh
      ? cached
      : await this.fetchProduct(barcode).catch((error: unknown) => {
          if (cached && error instanceof DomainError) return cached;
          throw error;
        });
    const articleDraft = articleFromReference(barcode, reference);

    return this.db.transaction(async (tx) => {
      if (reference !== cached) {
        await tx.query(
          `INSERT INTO open_food_facts (gencod,name,brand,category,quantity,details,fetched_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (gencod) DO UPDATE SET name=excluded.name, brand=excluded.brand,
             category=excluded.category, quantity=excluded.quantity, details=excluded.details,
             fetched_at=excluded.fetched_at
           WHERE open_food_facts.fetched_at IS NULL OR open_food_facts.fetched_at < excluded.fetched_at`,
          [
            barcode,
            reference.name,
            reference.brand,
            reference.category,
            reference.quantity,
            reference.details,
            reference.fetchedAt,
          ],
        );
      }
      const result = await tx.query(
        `INSERT INTO catalog (gencod,name,brand,category,source) VALUES ($1,$2,$3,$4,'openfoodfacts')
         ON CONFLICT (gencod) DO NOTHING`,
        [barcode, articleDraft.name, articleDraft.brand, articleDraft.category],
      );
      if (result.rowCount) {
        await tx.query('INSERT INTO inventory (gencod,on_hand) VALUES ($1,0)', [barcode]);
        await tx.query('UPDATE catalog_revision SET revision=revision+1');
      }
      const {
        rows: [product],
      } = await tx.query<StockedArticle>(
        `SELECT ${catalogWithInventory} FROM catalog WHERE gencod=$1`,
        [barcode],
      );
      if (!product) throw new Error('Imported catalog article is missing.');
      const { onHand, ...article } = product;
      return {
        article,
        onHand,
        reference: article.source
          ? {
              details: reference.details,
              fetchedAt: reference.fetchedAt?.toISOString() ?? null,
              quantity: reference.quantity,
            }
          : null,
      };
    });
  }

  async onModuleInit(): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock(520422)');
      await tx.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)');
      const name = '002-openfoodfacts';
      const done = await tx.query('SELECT 1 FROM schema_migrations WHERE name=$1', [name]);
      if (done.rowCount) return;
      const sql = await readFile(
        new URL('../../../infra/db/002-openfoodfacts.sql', import.meta.url),
        'utf8',
      );
      await tx.query(sql);
      await tx.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
    });
  }

  async preview(barcode: string): Promise<ArticlePreview> {
    const reference = await this.fetchProduct(barcode);
    return { article: articleFromReference(barcode, reference), quantity: reference.quantity };
  }

  private async fetchProduct(barcode: string): Promise<Reference> {
    const allowed = await this.redis.client
      .eval(rateLimit, 1, 'checkoff:openfoodfacts:requests', randomUUID())
      .catch(() => {
        throw new DomainError(
          503,
          'openfoodfacts_unavailable',
          'La recherche Open Food Facts est momentanément indisponible.',
        );
      });
    if (allowed !== 1)
      throw new DomainError(
        429,
        'openfoodfacts_rate_limit',
        'Limite Open Food Facts atteinte. Réessaie dans une minute.',
      );

    const url = new URL(`https://world.openfoodfacts.org/api/v2/product/${barcode}.json`);
    url.searchParams.set('fields', fields.join(','));
    const response = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent':
          process.env.OPEN_FOOD_FACTS_USER_AGENT ||
          'Checkoff/0.1 (https://github.com/Radiou22/Checkoff)',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(6500),
    }).catch(() => null);
    if (response?.status === 404) throw missing();
    if (response?.status === 429) {
      throw new DomainError(
        429,
        'openfoodfacts_rate_limit',
        'Open Food Facts limite les requêtes. Réessaie dans une minute.',
      );
    }
    if (!response?.ok) {
      throw new DomainError(
        503,
        'openfoodfacts_unavailable',
        'Open Food Facts est momentanément indisponible.',
      );
    }
    return decodeProduct(await response.json().catch(() => null), barcode);
  }
}
