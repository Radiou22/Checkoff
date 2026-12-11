import type {
  BeforeApplicationShutdown,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Injectable,
  Logger,
  Param,
  Post,
  Res,
  StreamableFile,
} from '@nestjs/common';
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
import { z } from 'zod';

import type {
  Printer,
  PrinterCreated,
  PrinterIdentity,
  PrintJob,
  PrintResult,
  User,
} from '@checkoff/contracts';
import {
  DomainError,
  printerCreated,
  printerInput,
  printer as printerSchema,
  printerTokenPrefix,
  printJob,
  printRequest,
  printResult,
  uuid,
} from '@checkoff/contracts';
import type { Queryable } from '@checkoff/infra';
import {
  Database,
  fromEnvInt,
  publishEvent,
  readReceipt,
  readSale,
  renderTicketEscPos,
} from '@checkoff/infra';
import { SharedRedis } from '@checkoff/service';

import type { Actor } from './auth.js';
import { CurrentActor, CurrentPrinter, PrinterAgent, Requires } from './auth.js';
import { ErrorDto } from './dtos.js';

/** Canal Redis des travaux d'impression : le réplica qui tient le flux de l'imprimante le relaie. */
export const printChannel = 'checkoff:print';

/** Un ticket pas imprimé dans ce délai est abandonné : le client est parti. */
const expiryMinutes = 10;
/** Sans signe de vie de l'agent depuis une minute, l'imprimante est hors ligne. */
const onlineSeconds = 60;

const printMessage = z.discriminatedUnion('type', [
  z.object({ jobId: uuid, printerId: uuid, type: z.literal('job') }),
  z.object({ printerId: uuid, type: z.literal('revoked') }),
]);

class PrinterDto extends createZodDto(printerSchema) {}
class PrinterCreatedDto extends createZodDto(printerCreated) {}
class PrinterInputDto extends createZodDto(printerInput) {}
class PrintJobDto extends createZodDto(printJob) {}
class PrintRequestDto extends createZodDto(printRequest) {}
class PrintResultDto extends createZodDto(printResult) {}
class IdDto extends createZodDto(z.object({ id: uuid })) {}

const printerColumns = `id, name, last_seen_at AS "lastSeenAt",
  coalesce(last_seen_at > now() - interval '${onlineSeconds} seconds', false) AS online`;
const jobColumns = `j.id, j.sale_id AS "saleId", j.printer_id AS "printerId", j.kind, j.state,
  j.error, j.created_at AS "createdAt", j.finished_at AS "finishedAt"`;

interface PrinterRow extends Omit<Printer, 'lastSeenAt'> {
  lastSeenAt: Date | null;
}
interface JobRow extends Omit<PrintJob, 'createdAt' | 'finishedAt'> {
  attempts: number;
  cashierId: string;
  createdAt: Date;
  finishedAt: Date | null;
}

function printerOf(row: PrinterRow): Printer {
  return { ...row, lastSeenAt: row.lastSeenAt?.toISOString() ?? null };
}

function jobOf({ attempts: _attempts, cashierId: _cashier, ...row }: JobRow): PrintJob {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

function parse(message: string): unknown {
  try {
    return JSON.parse(message);
  } catch {
    return null;
  }
}

function tokenHash(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

/** Flux d'un agent d'impression ouvert sur ce réplica. */
interface AgentStream {
  close: () => void;
  printerId: string;
  send: (jobId: string) => void;
}

/**
 * Impression des tickets (docs/impression-tickets.md). La table print_jobs est la file durable :
 * le flux SSE de l'agent ne sert qu'à le prévenir, et une reconnexion rattrape les travaux
 * `pending` ou `sent`. L'agent télécharge ensuite le ticket ESC/POS et renvoie le résultat.
 */
@Injectable()
export class PrintService
  implements BeforeApplicationShutdown, OnApplicationShutdown, OnModuleInit
{
  private readonly log = new Logger(PrintService.name);
  private readonly streams = new Set<AgentStream>();
  private subscriber?: Redis;

  constructor(
    private readonly db: Database,
    private readonly redis: SharedRedis,
  ) {}

  beforeApplicationShutdown(): void {
    for (const stream of this.streams) stream.close();
  }

  /** Ticket ESC/POS d'un travail de cette imprimante ; une réimpression est marquée DUPLICATA. */
  async content(printer: PrinterIdentity, jobId: string): Promise<Buffer> {
    await this.expire(printer.id);
    const job = await this.db.transaction(async (tx) => {
      const current = await this.findJob(tx, jobId, true);
      if (current?.printerId !== printer.id)
        throw new DomainError(404, 'print_job_not_found', 'Travail d’impression inconnu.');
      if (current.state === 'printed' || current.state === 'failed')
        throw new DomainError(409, 'print_job_finished', 'Ce travail d’impression est terminé.');
      await tx.query(
        "UPDATE print_jobs SET state='sent', attempts=attempts+1, sent_at=now() WHERE id=$1",
        [jobId],
      );
      return current;
    });
    await this.announce({ ...job, state: 'sent' });
    // Un ticket déjà téléchargé a pu sortir avant une panne de l'agent : le double est visible.
    const duplicate = job.kind === 'duplicate' || job.attempts > 0;
    const sale = await readSale(this.db.pool, job.saleId);
    return renderTicketEscPos({
      duplicate,
      receipt: await readReceipt(this.db.pool, sale, 'ticket'),
    });
  }

  async create(name: string): Promise<PrinterCreated> {
    const token = printerTokenPrefix + randomBytes(32).toString('base64url');
    const {
      rows: [row],
    } = await this.db.pool
      .query<PrinterRow>(
        `INSERT INTO printers (name, token_hash) VALUES ($1, $2) RETURNING ${printerColumns}`,
        [name, tokenHash(token)],
      )
      .catch((error: unknown) => {
        if ((error as { code?: string }).code === '23505')
          throw new DomainError(409, 'printer_name_taken', 'Une imprimante porte déjà ce nom.');
        throw error;
      });
    if (!row) throw new Error('Imprimante non créée.');
    return { printer: printerOf(row), token };
  }

  async list(): Promise<Printer[]> {
    const { rows } = await this.db.pool.query<PrinterRow>(
      `SELECT ${printerColumns} FROM printers WHERE revoked_at IS NULL ORDER BY lower(name)`,
    );
    return rows.map((row) => printerOf(row));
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
      this.log.warn('Redis indisponible pour les imprimantes.');
    });
    subscriber.on('message', (_channel: string, message: string) => {
      this.receive(message);
    });
    this.subscriber = subscriber;
    subscriber.subscribe(printChannel).catch(() => {
      this.log.warn('Abonnement aux travaux d’impression impossible.');
    });
  }

  /** Flux de l'agent : travaux en attente d'abord, puis les nouveaux au fil de l'eau. */
  async open(printer: PrinterIdentity, response: ServerResponse): Promise<void> {
    await this.seen(printer.id);
    await this.expire(printer.id);
    response.writeHead(200, {
      'Cache-Control': 'no-cache',
      'Content-Type': 'text/event-stream; charset=utf-8',
      'X-Accel-Buffering': 'no',
    });
    response.write('retry: 3000\n\n');
    const stream: AgentStream = {
      close: () => response.end(),
      printerId: printer.id,
      send: (jobId) => response.write(`event: job\ndata: ${JSON.stringify({ id: jobId })}\n\n`),
    };
    // Abonné avant la lecture de la file : un travail créé entre les deux arrive deux fois au
    // pire, et l'agent ignore un identifiant qu'il traite déjà.
    this.streams.add(stream);
    const { rows } = await this.db.pool.query<{ id: string }>(
      `SELECT id FROM print_jobs WHERE printer_id=$1 AND state IN ('pending','sent')
       ORDER BY created_at`,
      [printer.id],
    );
    for (const { id } of rows) stream.send(id);
    // Le heartbeat garde la connexion ouverte et sert de signe de vie à l'imprimante.
    const heartbeat = setInterval(
      () => {
        response.write(': ping\n\n');
        void this.seen(printer.id);
      },
      fromEnvInt('EVENTS_HEARTBEAT_MS', 25_000),
    );
    response.on('close', () => {
      clearInterval(heartbeat);
      this.streams.delete(stream);
    });
  }

  /**
   * Ticket demandé depuis la caisse : la première impression d'une vente est l'originale, les
   * suivantes des duplicatas. Un travail encore en attente pour la vente est renvoyé tel quel.
   */
  async request(saleId: string, printerId: string, actor: User): Promise<PrintJob> {
    const sale = await readSale(this.db.pool, saleId, actor);
    if (!sale.paidAt) throw new DomainError(409, 'checkout_unpaid', 'La vente doit être réglée.');
    const job = await this.db.transaction(async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [saleId]);
      const { rowCount } = await tx.query(
        'SELECT 1 FROM printers WHERE id=$1 AND revoked_at IS NULL',
        [printerId],
      );
      if (!rowCount) throw new DomainError(404, 'printer_not_found', 'Imprimante inconnue.');
      const {
        rows: [waiting],
      } = await tx.query<{ id: string }>(
        `SELECT id FROM print_jobs WHERE sale_id=$1 AND state IN ('pending','sent')
         AND created_at > now() - interval '${expiryMinutes} minutes'`,
        [saleId],
      );
      if (waiting) return { created: false, id: waiting.id };
      const {
        rows: [created],
      } = await tx.query<{ id: string }>(
        `INSERT INTO print_jobs (sale_id, printer_id, kind, requested_by)
         SELECT $1, $2, CASE WHEN EXISTS (
           SELECT 1 FROM print_jobs WHERE sale_id=$1 AND kind='ticket'
         ) THEN 'duplicate' ELSE 'ticket' END, $3
         RETURNING id`,
        [saleId, printerId, actor.id],
      );
      if (!created) throw new Error('Travail d’impression non créé.');
      return { created: true, id: created.id };
    });
    const current = await this.findJob(this.db.pool, job.id);
    if (!current) throw new Error('Travail d’impression introuvable.');
    if (job.created) {
      await this.redis.client
        .publish(printChannel, JSON.stringify({ jobId: job.id, printerId, type: 'job' }))
        .catch(() => 0);
      await this.announce(current);
    }
    return jobOf(current);
  }

  /** Résultat de l'agent ; un résultat rejoué sur un travail terminé ne change rien. */
  async result(printer: PrinterIdentity, jobId: string, result: PrintResult): Promise<PrintJob> {
    await this.seen(printer.id);
    const {
      rows: [updated],
    } = await this.db.pool.query<{ id: string }>(
      `UPDATE print_jobs SET state=$3, error=$4, finished_at=now()
       WHERE id=$1 AND printer_id=$2 AND state IN ('pending','sent') RETURNING id`,
      [
        jobId,
        printer.id,
        result.state,
        result.state === 'failed'
          ? (result.error ?? 'L’imprimante n’a pas imprimé le ticket.')
          : null,
      ],
    );
    const job = await this.findJob(this.db.pool, jobId);
    if (job?.printerId !== printer.id)
      throw new DomainError(404, 'print_job_not_found', 'Travail d’impression inconnu.');
    if (updated) await this.announce(job);
    return jobOf(job);
  }

  /** Révocation : le jeton ne vaut plus rien et le flux ouvert de l'agent se ferme. */
  async revoke(id: string): Promise<void> {
    const { rowCount } = await this.db.pool.query(
      'UPDATE printers SET revoked_at=now() WHERE id=$1 AND revoked_at IS NULL',
      [id],
    );
    if (!rowCount) throw new DomainError(404, 'printer_not_found', 'Imprimante inconnue.');
    await this.redis.client
      .publish(printChannel, JSON.stringify({ printerId: id, type: 'revoked' }))
      .catch(() => 0);
  }

  /** État de l'impression publié à la caisse de la vente. */
  private async announce(job: JobRow): Promise<void> {
    await publishEvent(this.redis.client, {
      cashierId: job.cashierId,
      event: { job: jobOf(job), type: 'print' },
    });
  }

  /** Tickets trop anciens abandonnés au lieu de sortir pour la vente suivante. */
  private async expire(printerId: string): Promise<void> {
    const { rows } = await this.db.pool.query<{ id: string }>(
      `UPDATE print_jobs SET state='failed', finished_at=now(),
         error='Ticket trop ancien : il n’a pas été imprimé.'
       WHERE printer_id=$1 AND state IN ('pending','sent')
         AND created_at <= now() - interval '${expiryMinutes} minutes'
       RETURNING id`,
      [printerId],
    );
    for (const { id } of rows) {
      const job = await this.findJob(this.db.pool, id);
      if (job) await this.announce(job);
    }
  }

  private async findJob(db: Queryable, id: string, lock = false): Promise<JobRow | undefined> {
    const {
      rows: [row],
    } = await db.query<JobRow>(
      `SELECT ${jobColumns}, j.attempts, s.cashier_id AS "cashierId"
       FROM print_jobs j JOIN sales s ON s.id = j.sale_id WHERE j.id=$1
       ${lock ? 'FOR UPDATE OF j' : ''}`,
      [id],
    );
    return row;
  }

  private receive(message: string): void {
    const decoded = printMessage.safeParse(parse(message));
    if (!decoded.success) return;
    const { printerId } = decoded.data;
    for (const stream of this.streams) {
      if (stream.printerId !== printerId) continue;
      if (decoded.data.type === 'job') stream.send(decoded.data.jobId);
      else stream.close();
    }
  }

  private async seen(printerId: string): Promise<void> {
    await this.db.pool
      .query('UPDATE printers SET last_seen_at=now() WHERE id=$1', [printerId])
      .catch(() => null);
  }
}

@ApiBearerAuth()
@ApiTags('Impression')
@ApiUnauthorizedResponse({ type: ErrorDto })
@Controller('api/printers')
export class PrintersController {
  constructor(private readonly printing: PrintService) {}

  @ApiCreatedResponse({ type: PrinterCreatedDto })
  @ApiOperation({ summary: 'Déclarer une imprimante ; son jeton de poste n’est montré qu’ici.' })
  @Post()
  @Requires('store:write')
  create(@Body() { name }: PrinterInputDto) {
    return this.printing.create(name);
  }

  @ApiOkResponse({ type: [PrinterDto] })
  @Get()
  @Requires('sales:sell', 'sales:read_all', 'store:write')
  list() {
    return this.printing.list();
  }

  @ApiNoContentResponse()
  @ApiOperation({ summary: 'Révoquer une imprimante : son jeton ne vaut plus rien.' })
  @Delete(':id')
  @HttpCode(204)
  @Requires('store:write')
  revoke(@Param() { id }: IdDto) {
    return this.printing.revoke(id);
  }
}

@ApiBearerAuth()
@ApiTags('Impression')
@ApiUnauthorizedResponse({ type: ErrorDto })
@Controller('api/checkouts')
export class PrintRequestsController {
  constructor(private readonly printing: PrintService) {}

  @ApiCreatedResponse({ type: PrintJobDto })
  @ApiOperation({
    summary:
      'Imprimer le ticket d’une vente réglée ; les impressions suivantes sont des duplicatas.',
  })
  @Post(':id/print')
  @Requires('sales:sell', 'sales:read_all')
  print(
    @Param() { id }: IdDto,
    @Body() { printerId }: PrintRequestDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.printing.request(id, printerId, actor);
  }
}

/** Routes de l'agent d'impression, ouvertes au seul jeton de poste (en-tête Bearer `ckp_…`). */
@ApiBearerAuth()
@ApiTags('Impression')
@ApiUnauthorizedResponse({ type: ErrorDto })
@Controller('api/print')
@PrinterAgent()
export class PrintAgentController {
  constructor(private readonly printing: PrintService) {}

  @ApiOkResponse({ schema: { format: 'binary', type: 'string' } })
  @ApiOperation({ summary: 'Ticket ESC/POS du travail ; le travail passe à « sent ».' })
  @ApiProduces('application/octet-stream')
  @Get('jobs/:id/content')
  async content(@Param() { id }: IdDto, @CurrentPrinter() printer: PrinterIdentity) {
    return new StreamableFile(await this.printing.content(printer, id), {
      type: 'application/octet-stream',
    });
  }

  @ApiOkResponse({ description: 'Flux text/event-stream : `event: job`, `data: {"id":"…"}`.' })
  @ApiOperation({
    summary: 'Flux de l’agent : travaux en attente, puis nouveaux travaux de son imprimante.',
  })
  @ApiProduces('text/event-stream')
  @Get('events')
  async events(@CurrentPrinter() printer: PrinterIdentity, @Res() response: ServerResponse) {
    await this.printing.open(printer, response);
  }

  @ApiOkResponse({ type: PrintJobDto })
  @HttpCode(200)
  @Post('jobs/:id/result')
  result(
    @Param() { id }: IdDto,
    @Body() result: PrintResultDto,
    @CurrentPrinter() printer: PrinterIdentity,
  ) {
    return this.printing.result(printer, id, result);
  }
}
