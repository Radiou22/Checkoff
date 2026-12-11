import type {
  BeforeApplicationShutdown,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { Controller, Delete, Get, HttpCode, Injectable, Logger, Post, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Redis } from 'ioredis';
import { createZodDto } from 'nestjs-zod';
import { createHash, randomBytes } from 'node:crypto';
import type { ServerResponse } from 'node:http';

import type { DisplayIdentity, DisplayPairing, DisplayView, User } from '@checkoff/contracts';
import { displayPairing, displayTokenPrefix, displayView, uuid } from '@checkoff/contracts';
import type { SaleRow } from '@checkoff/infra';
import { Database, fromEnvInt, publishEvent, saleColumns, saleDetails } from '@checkoff/infra';
import { SharedRedis } from '@checkoff/service';

import type { Actor } from './auth.js';
import { CurrentActor, CurrentDisplay, DisplayRoute, Requires } from './auth.js';
import { ErrorDto } from './dtos.js';
import { StoreService } from './store.js';

/** Canal Redis des caisses qui ont changé : le réplica qui tient l'afficheur le met à jour. */
export const displayChannel = 'checkoff:display';

/** Un appairage dure une journée de travail ; le caissier peut le défaire avant. */
const pairingHours = 12;

class DisplayPairingDto extends createZodDto(displayPairing) {}
class DisplayViewDto extends createZodDto(displayView) {}

/** Afficheur ouvert sur ce réplica. */
interface DisplayStream {
  cashierId: string;
  close: () => void;
  id: string;
  send: (view: DisplayView) => void;
}

/**
 * Afficheur client : le téléphone d'un client, appairé par QR code à la caisse d'un caissier,
 * montre la vente en cours de cette caisse. Le jeton `ckd_…` n'ouvre que /api/display et ne
 * voit que les articles, les quantités et les montants.
 */
@Injectable()
export class DisplayService
  implements BeforeApplicationShutdown, OnApplicationShutdown, OnModuleInit
{
  private readonly log = new Logger(DisplayService.name);
  private readonly streams = new Set<DisplayStream>();
  private subscriber?: Redis;

  constructor(
    private readonly db: Database,
    private readonly redis: SharedRedis,
    private readonly store: StoreService,
  ) {}

  beforeApplicationShutdown(): void {
    for (const stream of this.streams) stream.close();
  }

  /** Caisse modifiée (ligne, carte, paiement) : ses afficheurs se mettent à jour. */
  async changed(cashierId: string): Promise<void> {
    await this.redis.client
      .publish(displayChannel, JSON.stringify({ cashierId, type: 'changed' }))
      .catch(() => 0);
  }

  onApplicationShutdown(): void {
    this.subscriber?.disconnect();
  }

  onModuleInit(): void {
    const subscriber = this.redis.client.duplicate({
      commandTimeout: undefined,
      maxRetriesPerRequest: null,
    });
    subscriber.on('error', () => {
      this.log.warn('Redis indisponible pour les afficheurs client.');
    });
    subscriber.on('message', (_channel: string, message: string) => {
      void this.receive(message);
    });
    this.subscriber = subscriber;
    subscriber.subscribe(displayChannel).catch(() => {
      this.log.warn('Abonnement aux afficheurs client impossible.');
    });
  }

  /** Flux du téléphone : la vue tout de suite, puis à chaque changement de la caisse. */
  async open(display: DisplayIdentity, response: ServerResponse): Promise<void> {
    await this.seen(display.id);
    response.writeHead(200, {
      'Cache-Control': 'no-cache',
      'Content-Type': 'text/event-stream; charset=utf-8',
      'X-Accel-Buffering': 'no',
    });
    response.write('retry: 3000\n\n');
    const stream: DisplayStream = {
      cashierId: display.cashierId,
      close: () => response.end(),
      id: display.id,
      send: (view) => response.write(`data: ${JSON.stringify(view)}\n\n`),
    };
    this.streams.add(stream);
    stream.send(await this.view(display.cashierId));
    await this.announce(display, true);
    const heartbeat = setInterval(
      () => {
        response.write(': ping\n\n');
        void this.seen(display.id);
      },
      fromEnvInt('EVENTS_HEARTBEAT_MS', 25_000),
    );
    response.on('close', () => {
      clearInterval(heartbeat);
      this.streams.delete(stream);
      void this.announce(display, false);
    });
  }

  /** Nouveau téléphone pour la caisse de ce caissier ; le jeton n'est rendu qu'ici. */
  async pair(actor: User): Promise<DisplayPairing> {
    const token = displayTokenPrefix + randomBytes(32).toString('base64url');
    const {
      rows: [row],
    } = await this.db.pool.query<{ expiresAt: Date; id: string }>(
      `INSERT INTO customer_displays (cashier_id, token_hash, expires_at)
       VALUES ($1, $2, now() + interval '${pairingHours} hours')
       RETURNING id, expires_at AS "expiresAt"`,
      [actor.id, createHash('sha256').update(token).digest()],
    );
    if (!row) throw new Error('Afficheur non créé.');
    return { expiresAt: row.expiresAt.toISOString(), id: row.id, token };
  }

  /** Dissocie tous les téléphones de la caisse : leurs jetons ne valent plus rien. */
  async unpair(actor: User): Promise<void> {
    await this.db.pool.query(
      'UPDATE customer_displays SET revoked_at=now() WHERE cashier_id=$1 AND revoked_at IS NULL',
      [actor.id],
    );
    await this.redis.client
      .publish(displayChannel, JSON.stringify({ cashierId: actor.id, type: 'unpaired' }))
      .catch(() => 0);
  }

  /** Dernière vente de la caisse, réduite à ce que le client a le droit de voir. */
  async view(cashierId: string): Promise<DisplayView> {
    const { name: store } = await this.store.profile();
    const {
      rows: [row],
    } = await this.db.pool.query<SaleRow>(
      `SELECT ${saleColumns} FROM sales s LEFT JOIN loyalty_cards c ON c.id = s.loyalty_id
       WHERE s.cashier_id = $1 ORDER BY s.created_at DESC, s.id DESC LIMIT 1`,
      [cashierId],
    );
    if (!row) return { sale: null, store };
    const sale = await saleDetails(this.db.pool, row);
    return {
      sale: {
        changeCents: sale.payment?.changeCents ?? null,
        id: sale.id,
        itemCount: sale.totals.itemCount,
        lines: sale.lines.map((line) => ({
          gencod: line.gencod,
          name: line.name,
          quantity: line.quantity,
          soldByWeight: line.soldByWeight ?? false,
          totalCents: line.totalCents,
          unitPriceCents: line.unitPriceCents,
        })),
        paidAt: sale.paidAt,
        status: sale.status,
        totalCents: sale.totals.totalCents,
      },
      store,
    };
  }

  /** Le caissier voit dans la pop-up d'appairage que le téléphone est relié. */
  private async announce(display: DisplayIdentity, connected: boolean): Promise<void> {
    await publishEvent(this.redis.client, {
      cashierId: display.cashierId,
      event: { connected, displayId: display.id, type: 'display' },
    });
  }

  private async receive(message: string): Promise<void> {
    let decoded: { cashierId?: unknown; type?: unknown };
    try {
      decoded = JSON.parse(message) as typeof decoded;
    } catch {
      return;
    }
    const cashierId = uuid.safeParse(decoded.cashierId);
    if (!cashierId.success) return;
    const targets = [...this.streams].filter((stream) => stream.cashierId === cashierId.data);
    if (targets.length === 0) return;
    if (decoded.type === 'unpaired') {
      for (const stream of targets) stream.close();
      return;
    }
    const view = await this.view(cashierId.data).catch(() => null);
    if (!view) return;
    for (const stream of targets) stream.send(view);
  }

  private async seen(id: string): Promise<void> {
    await this.db.pool
      .query('UPDATE customer_displays SET last_seen_at=now() WHERE id=$1', [id])
      .catch(() => null);
  }
}

@ApiBearerAuth()
@ApiTags('Afficheur client')
@ApiUnauthorizedResponse({ type: ErrorDto })
@Controller('api/displays')
@Requires('sales:sell')
export class DisplaysController {
  constructor(private readonly displays: DisplayService) {}

  @ApiCreatedResponse({ type: DisplayPairingDto })
  @ApiOperation({
    summary:
      'Appairer un téléphone à sa caisse : le jeton, mis dans le QR code, n’est rendu qu’ici.',
  })
  @Post()
  pair(@CurrentActor() actor: Actor) {
    return this.displays.pair(actor);
  }

  @ApiNoContentResponse()
  @ApiOperation({ summary: 'Dissocier les téléphones de sa caisse.' })
  @Delete()
  @HttpCode(204)
  unpair(@CurrentActor() actor: Actor) {
    return this.displays.unpair(actor);
  }
}

/** Routes du téléphone, ouvertes au seul jeton d'afficheur (en-tête Bearer `ckd_…`). */
@ApiBearerAuth()
@ApiTags('Afficheur client')
@ApiUnauthorizedResponse({ type: ErrorDto })
@Controller('api/display')
@DisplayRoute()
export class DisplayController {
  constructor(private readonly displays: DisplayService) {}

  @ApiOkResponse({ description: 'Flux text/event-stream : la vue à chaque changement.' })
  @ApiOperation({ summary: 'Flux de l’afficheur client : vente en cours de la caisse appairée.' })
  @ApiProduces('text/event-stream')
  @Get('events')
  async events(@CurrentDisplay() display: DisplayIdentity, @Res() response: ServerResponse) {
    await this.displays.open(display, response);
  }

  @ApiOkResponse({ type: DisplayViewDto })
  @ApiOperation({ summary: 'Vente en cours de la caisse appairée.' })
  @Get()
  view(@CurrentDisplay() display: DisplayIdentity) {
    return this.displays.view(display.cashierId);
  }
}
