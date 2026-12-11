import type {
  BeforeApplicationShutdown,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { Controller, Get, Injectable, Logger, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiExtraModels,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
  ApiUnauthorizedResponse,
  getSchemaPath,
} from '@nestjs/swagger';
import type { Redis } from 'ioredis';
import type { ServerResponse } from 'node:http';
import { z } from 'zod';

import type { Actor, LiveEvent, PublishedEvent } from '@checkoff/contracts';
import { can, publishedEvent, uuid } from '@checkoff/contracts';
import { eventsChannel, fromEnvInt, revokedSessionsChannel } from '@checkoff/infra';
import { SharedRedis } from '@checkoff/service';

import { CurrentActor } from './auth.js';
import { DeliveryEventDto, ErrorDto, StockEventDto } from './dtos.js';

/** Flux SSE ouvert par une session : reçoit les évènements qu'elle a le droit de voir. */
interface Stream {
  actor: Actor;
  close: () => void;
  send: (event: LiveEvent) => void;
}

const revokedSessions = z.array(uuid);

function parse(message: string): unknown {
  try {
    return JSON.parse(message);
  } catch {
    return null;
  }
}

/** Un vendeur ne suit que ses propres ventes ; les rôles qui voient toutes les ventes, tout. */
function visible(stream: Stream, { cashierId }: PublishedEvent): boolean {
  return (
    cashierId === null || can(stream.actor.role, 'sales:read_all') || cashierId === stream.actor.id
  );
}

/**
 * Temps réel : chaque réplica de l'API s'abonne aux canaux Redis et relaie les évènements publiés
 * par les services (job runner, stock) vers les flux SSE ouverts chez lui. Un client connecté à
 * n'importe quel réplica reçoit donc tous les évènements, quelle que soit leur origine.
 */
@Injectable()
export class LiveEvents implements BeforeApplicationShutdown, OnApplicationShutdown, OnModuleInit {
  private readonly log = new Logger(LiveEvents.name);
  private readonly streams = new Set<Stream>();
  private subscriber?: Redis;

  constructor(private readonly redis: SharedRedis) {}

  /** Ferme les flux avant l'arrêt du serveur HTTP, qui attendrait sinon leurs connexions. */
  beforeApplicationShutdown(): void {
    for (const stream of this.streams) stream.close();
  }

  onApplicationShutdown(): void {
    this.subscriber?.disconnect();
  }

  onModuleInit(): void {
    // Connexion dédiée : un client abonné ne peut plus envoyer d'autres commandes. Elle se
    // réabonne d'elle-même après une coupure de Redis.
    const subscriber = this.redis.client.duplicate({
      commandTimeout: undefined,
      maxRetriesPerRequest: null,
    });
    subscriber.on('error', () => {
      this.log.warn('Redis indisponible pour le temps réel.');
    });
    subscriber.on('message', (channel: string, message: string) => {
      this.receive(channel, message);
    });
    this.subscriber = subscriber;
    subscriber.subscribe(eventsChannel, revokedSessionsChannel).catch(() => {
      this.log.warn('Abonnement aux évènements temps réel impossible.');
    });
  }

  open(actor: Actor, response: ServerResponse): void {
    // no-transform : un relais (Cloudflare) ne compresse pas le flux, ce qui retiendrait les messages.
    response.writeHead(200, {
      'Cache-Control': 'no-cache, no-transform',
      'Content-Type': 'text/event-stream; charset=utf-8',
      'X-Accel-Buffering': 'no',
    });
    // Délai de reconnexion conseillé au client, puis commentaires réguliers pour que les proxys
    // ne coupent pas une connexion silencieuse.
    response.write('retry: 3000\n\n');
    const heartbeat = setInterval(
      () => {
        response.write(': ping\n\n');
      },
      fromEnvInt('EVENTS_HEARTBEAT_MS', 25_000),
    );
    const stream: Stream = {
      actor,
      close: () => response.end(),
      send: (event) => response.write(`data: ${JSON.stringify(event)}\n\n`),
    };
    this.streams.add(stream);
    response.on('close', () => {
      clearInterval(heartbeat);
      this.streams.delete(stream);
    });
  }

  private receive(channel: string, message: string): void {
    if (channel === revokedSessionsChannel) {
      const ended = revokedSessions.safeParse(parse(message));
      if (!ended.success) return;
      const sessions = new Set(ended.data);
      for (const stream of this.streams) if (sessions.has(stream.actor.sessionId)) stream.close();
      return;
    }
    const published = publishedEvent.safeParse(parse(message));
    if (!published.success) {
      this.log.warn('Évènement temps réel invalide ignoré.');
      return;
    }
    for (const stream of this.streams)
      if (visible(stream, published.data)) stream.send(published.data.event);
  }
}

@ApiBearerAuth()
@ApiExtraModels(DeliveryEventDto, StockEventDto)
@ApiTags('Temps réel')
@ApiUnauthorizedResponse({ type: ErrorDto })
@Controller('api/events')
export class EventsController {
  constructor(private readonly events: LiveEvents) {}

  @ApiOkResponse({
    description:
      'Flux text/event-stream : chaque message `data:` porte un évènement JSON. Un commentaire est envoyé toutes les 25 s pour garder la connexion ouverte.',
    schema: {
      oneOf: [{ $ref: getSchemaPath(DeliveryEventDto) }, { $ref: getSchemaPath(StockEventDto) }],
    },
  })
  @ApiOperation({
    description:
      'Server-Sent Events : état des envois de justificatifs (réservé au caissier de la vente et aux administrateurs) et stock des articles (pour tous). Le flux se ferme quand la session prend fin (déconnexion, clôture de caisse, compte désactivé).',
    summary: 'Suivre les évènements en temps réel',
  })
  @ApiProduces('text/event-stream')
  @Get()
  open(@CurrentActor() actor: Actor, @Res() response: ServerResponse): void {
    this.events.open(actor, response);
  }
}
