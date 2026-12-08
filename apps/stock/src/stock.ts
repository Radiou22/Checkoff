import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Injectable,
  Module,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

import type { Stock } from '@checkoff/contracts';
import {
  DomainError,
  gencod,
  queryCursor,
  stockCheck,
  stockLines,
  stockUpdate,
  uuid,
} from '@checkoff/contracts';
import type { Queryable } from '@checkoff/infra';
import { Database, publishEvent } from '@checkoff/infra';
import { healthController, InternalGuard, Migrations, SharedRedis } from '@checkoff/service';

type Lines = z.infer<typeof stockLines>['lines'];

class GencodCursor extends createZodDto(queryCursor(gencod)) {}
class GencodParam extends createZodDto(z.object({ gencod })) {}
class SaleParam extends createZodDto(z.object({ saleId: uuid })) {}
class StockCheckDto extends createZodDto(stockCheck) {}
class StockLinesDto extends createZodDto(stockLines) {}
class StockUpdateDto extends createZodDto(stockUpdate) {}

const stockColumns = 'gencod, on_hand AS "onHand", 0 AS reserved, on_hand AS available';

/** Lignes triées par GENCOD : deux demandes pour le même panier donnent la même empreinte. */
function normalized(lines: Lines): Lines {
  return lines
    .map(({ gencod: code, quantity }) => ({ gencod: code, quantity }))
    .toSorted((left, right) => left.gencod.localeCompare(right.gencod));
}

function sameLines(recorded: Lines | null, lines: Lines): boolean {
  // Mouvements antérieurs à la migration 009 : leurs lignes n'ont pas été gardées.
  return recorded === null || JSON.stringify(recorded) === JSON.stringify(normalized(lines));
}

function mismatch(): DomainError {
  return new DomainError(
    409,
    'stock_exit_mismatch',
    'Le stock a déjà été sorti pour d’autres articles de cette vente.',
  );
}

function insufficient(code: string): DomainError {
  return new DomainError(409, 'insufficient_stock', `Stock insuffisant pour l’article ${code}.`);
}

/** Lit les quantités des lignes demandées et refuse s'il en manque une, sans rien modifier. */
async function shortage(db: Queryable, lines: Lines, lock: boolean): Promise<void> {
  const { rows } = await db.query<{ gencod: string; onHand: number }>(
    `SELECT gencod, on_hand AS "onHand" FROM inventory WHERE gencod=ANY($1::text[])
     ORDER BY gencod ${lock ? 'FOR UPDATE' : ''}`,
    [lines.map((line) => line.gencod)],
  );
  const stock = new Map(rows.map((row) => [row.gencod, row.onHand]));
  const missing = lines.find((line) => (stock.get(line.gencod) ?? 0) < line.quantity);
  if (missing) throw insufficient(missing.gencod);
}

/**
 * Quantités en stock. Seul ce service lit et écrit inventory et stock_movements : la caisse lui
 * demande de vérifier puis de sortir les articles d'une vente, les articles d'initialiser un stock.
 */
@Injectable()
export class StockService {
  constructor(
    private readonly db: Database,
    private readonly redis: SharedRedis,
  ) {}

  /**
   * Contrôle avant paiement. Si la sortie de cette vente est déjà enregistrée (réponse perdue
   * puis encaissement rejoué), ses articles lui sont acquis : le contrôle passe, à condition que
   * les lignes soient celles qui ont été sorties.
   */
  async available(saleId: string, lines: Lines): Promise<void> {
    const {
      rows: [movement],
    } = await this.db.pool.query<{ lines: Lines | null }>(
      'SELECT lines FROM stock_movements WHERE sale_id=$1',
      [saleId],
    );
    if (movement) {
      if (!sameLines(movement.lines, lines)) throw mismatch();
      return;
    }
    await shortage(this.db.pool, lines, false);
  }

  /** Sortie des articles d'une vente payée, une seule fois par vente même si l'appel est rejoué. */
  async exit(saleId: string, lines: Lines): Promise<void> {
    const moved = await this.db.transaction(async (tx) => {
      const { rowCount } = await tx.query(
        'INSERT INTO stock_movements (sale_id, lines) VALUES ($1,$2) ON CONFLICT DO NOTHING',
        [saleId, JSON.stringify(normalized(lines))],
      );
      if (!rowCount) {
        const {
          rows: [movement],
        } = await tx.query<{ lines: Lines | null }>(
          'SELECT lines FROM stock_movements WHERE sale_id=$1',
          [saleId],
        );
        if (!sameLines(movement?.lines ?? null, lines)) throw mismatch();
        return [];
      }
      // Verrous pris dans l'ordre des GENCOD : deux ventes concurrentes ne s'interbloquent pas.
      await shortage(tx, lines, true);
      const { rows } = await tx.query<Stock>(
        `UPDATE inventory i SET on_hand = i.on_hand - line.quantity
         FROM unnest($1::text[], $2::integer[]) AS line(gencod,quantity) WHERE i.gencod = line.gencod
         RETURNING i.gencod, i.on_hand AS "onHand", 0 AS reserved, i.on_hand AS available`,
        [lines.map((line) => line.gencod), lines.map((line) => line.quantity)],
      );
      return rows;
    });
    // Après la validation : les autres caisses voient le stock restant sans recharger la page.
    for (const stock of moved) await this.announce(stock);
  }

  async find(code: string): Promise<Stock> {
    const {
      rows: [result],
    } = await this.db.pool.query<Stock>(`SELECT ${stockColumns} FROM inventory WHERE gencod=$1`, [
      code,
    ]);
    if (!result) throw new DomainError(404, 'article_not_found', 'Article inconnu.');
    return result;
  }

  /** Stock initial à zéro d'un nouvel article ; rejouer l'appel ne change rien. */
  async init(code: string): Promise<Stock> {
    await this.db.pool.query(
      'INSERT INTO inventory (gencod, on_hand) VALUES ($1,0) ON CONFLICT DO NOTHING',
      [code],
    );
    return this.find(code);
  }

  async list(after = '') {
    const { rows } = await this.db.pool.query<Stock>(
      `SELECT ${stockColumns} FROM inventory WHERE gencod>$1 ORDER BY gencod LIMIT 101`,
      [after],
    );
    return { items: rows.slice(0, 100), nextAfter: rows[100] ? (rows[99]?.gencod ?? null) : null };
  }

  /** Article retiré de la base : son stock disparaît avec lui ; rejouer l'appel ne change rien. */
  async remove(code: string): Promise<void> {
    await this.db.pool.query('DELETE FROM inventory WHERE gencod=$1', [code]);
  }

  /** Correction manuelle : refusée si une vente a changé la quantité affichée entre-temps. */
  async set(code: string, onHand: number, expectedOnHand: number): Promise<Stock> {
    const {
      rows: [stock],
    } = await this.db.pool.query<Stock>(
      `UPDATE inventory SET on_hand=$2 WHERE gencod=$1 AND on_hand=$3 RETURNING ${stockColumns}`,
      [code, onHand, expectedOnHand],
    );
    if (stock) {
      await this.announce(stock);
      return stock;
    }

    const current = await this.find(code);
    throw new DomainError(
      409,
      'stock_changed',
      `Le stock a changé pendant la saisie : il est maintenant de ${current.onHand}. Vérifie la quantité puis enregistre à nouveau.`,
    );
  }

  private announce(stock: Stock): Promise<void> {
    return publishEvent(this.redis.client, { cashierId: null, event: { stock, type: 'stock' } });
  }
}

@Controller('internal')
class StockController {
  constructor(private readonly stock: StockService) {}

  @HttpCode(204)
  @Post('availability')
  available(@Body() { lines, saleId }: StockCheckDto) {
    return this.stock.available(saleId, lines);
  }

  @HttpCode(204)
  @Put('exits/:saleId')
  exit(@Param() { saleId }: SaleParam, @Body() { lines }: StockLinesDto) {
    return this.stock.exit(saleId, lines);
  }

  @Get('stock/:gencod')
  find(@Param() { gencod: code }: GencodParam) {
    return this.stock.find(code);
  }

  @HttpCode(200)
  @Post('stock/:gencod')
  init(@Param() { gencod: code }: GencodParam) {
    return this.stock.init(code);
  }

  @Get('stock')
  list(@Query() { after }: GencodCursor) {
    return this.stock.list(after);
  }

  @Delete('stock/:gencod')
  @HttpCode(204)
  remove(@Param() { gencod: code }: GencodParam) {
    return this.stock.remove(code);
  }

  @Put('stock/:gencod')
  set(@Param() { gencod: code }: GencodParam, @Body() input: StockUpdateDto) {
    return this.stock.set(code, input.onHand, input.expectedOnHand);
  }
}

@Module({
  controllers: [healthController('stock'), StockController],
  providers: [
    Database,
    Migrations,
    SharedRedis,
    StockService,
    { provide: APP_GUARD, useClass: InternalGuard },
  ],
})
export class StockModule {}
