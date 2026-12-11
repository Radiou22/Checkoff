import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Ip,
  Param,
  Patch,
  Post,
  Put,
  Query,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import type { Role } from '@checkoff/contracts';
import { assignableRoles, DomainError } from '@checkoff/contracts';

import type { Actor } from './auth.js';
import { CurrentActor, Public, Requires } from './auth.js';
import { ArticlesClient, StockClient, UsersClient } from './clients.js';
import {
  ArticleCreateDto,
  ArticleDto,
  ArticleImportDto,
  ArticlePatchDto,
  ArticlePreviewDto,
  ArticlesDto,
  BillingDto,
  ClosingCursor,
  ClosingQueuedDto,
  ClosingReportsDto,
  ClosingRequestDto,
  CodeParam,
  DeliveryDto,
  DeliveryRequestDto,
  DocumentParam,
  ErrorDto,
  GencodCursor,
  GencodParam,
  IdParam,
  ImportedArticleDto,
  InvoiceDto,
  LineParam,
  LoginDto,
  LoyaltyCardDto,
  LoyaltyCardsDto,
  LoyaltyCursor,
  LoyaltyDto,
  LoyaltyInputDto,
  LoyaltyLinkDto,
  LoyaltyUpdateDto,
  PaymentDto,
  QuantityDto,
  RegisterClosedDto,
  SaleCursor,
  SaleDto,
  SalesDto,
  SessionDto,
  StockDto,
  StockInputDto,
  StocksDto,
  UserCursor,
  UserDto,
  UserInputDto,
  UsersDto,
  UserUpdateDto,
} from './dtos.js';
import { LoyaltyService } from './loyalty.js';
import { ReportsService } from './reports.js';
import { SalesService } from './sales.js';

@ApiBadRequestResponse({ type: ErrorDto })
@ApiTags('Authentification')
@ApiUnauthorizedResponse({ type: ErrorDto })
@Controller('api/auth')
export class AuthController {
  constructor(private readonly users: UsersClient) {}

  @ApiCreatedResponse({ type: SessionDto })
  @Post('login')
  @Public()
  login(@Ip() ip: string, @Body() input: LoginDto) {
    return this.users.login(ip, input);
  }

  @ApiBearerAuth()
  @ApiResponse({ status: 204 })
  @HttpCode(204)
  @Post('logout')
  logout(@CurrentActor() actor: Actor) {
    return this.users.end(actor.sessionId);
  }

  @ApiBearerAuth()
  @ApiOkResponse({ type: UserDto })
  @Get('me')
  me(@CurrentActor() { active, id, role, username }: Actor) {
    return { active, id, role, username };
  }
}

/** Refuse d'agir sur un rôle que le compte ne gère pas (voir assignableRoles). */
function ensureAssignable(actor: Actor, role: Role): void {
  if (!assignableRoles(actor.role).includes(role))
    throw new DomainError(403, 'role_not_assignable', 'Ton rôle ne permet pas de gérer ce compte.');
}

@ApiBearerAuth()
@ApiForbiddenResponse({ type: ErrorDto })
@ApiTags('Utilisateurs')
@Controller('api/users')
@Requires('accounts:manage')
export class UsersController {
  constructor(private readonly users: UsersClient) {}

  @ApiOkResponse({ type: UsersDto })
  @Get()
  all(@Query() { after }: UserCursor) {
    return this.users.list(after);
  }

  /** Un compte ne crée que des rôles qu'il peut attribuer : un gérant ne crée pas de patron. */
  @ApiCreatedResponse({ type: UserDto })
  @Post()
  create(@CurrentActor() actor: Actor, @Body() input: UserInputDto) {
    ensureAssignable(actor, input.role);
    return this.users.create(input);
  }

  /** Personne ne supprime son propre compte, ni un compte d'un rôle qu'il ne gère pas. */
  @ApiConflictResponse({ type: ErrorDto })
  @ApiNotFoundResponse({ type: ErrorDto })
  @ApiResponse({ status: 204 })
  @Delete(':id')
  @HttpCode(204)
  async remove(@CurrentActor() actor: Actor, @Param() { id }: IdParam) {
    if (id === actor.id)
      throw new DomainError(409, 'self_account', 'Tu ne peux pas supprimer ton propre compte.');

    const target = await this.users.find(id);
    ensureAssignable(actor, target.role);
    return this.users.remove(id);
  }

  /**
   * Personne ne désactive son propre compte ni ne change son rôle. Un compte ne modifie que les
   * comptes des rôles qu'il gère, et ne leur donne qu'un rôle qu'il peut attribuer.
   */
  @ApiConflictResponse({ type: ErrorDto })
  @ApiNotFoundResponse({ type: ErrorDto })
  @ApiOkResponse({ type: UserDto })
  @Patch(':id')
  async update(
    @CurrentActor() actor: Actor,
    @Param() { id }: IdParam,
    @Body() changes: UserUpdateDto,
  ) {
    const changesRole = changes.role !== undefined && changes.role !== actor.role;
    if (id === actor.id && (changes.active === false || changesRole))
      throw new DomainError(
        409,
        'self_account',
        'Tu ne peux ni désactiver ton propre compte, ni changer ton rôle.',
      );

    if (id !== actor.id) {
      const target = await this.users.find(id);
      ensureAssignable(actor, target.role);
      if (changes.role !== undefined) ensureAssignable(actor, changes.role);
    }
    return this.users.update(id, changes);
  }
}

@ApiBadRequestResponse({ type: ErrorDto })
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ErrorDto })
@ApiTags('Rapports')
@ApiUnauthorizedResponse({ type: ErrorDto })
@Controller('api/reports/closing')
@Requires('reports:read')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @ApiOkResponse({ type: ClosingReportsDto })
  @ApiOperation({ summary: 'Rapports de clôture, du plus récent au plus ancien' })
  @Get()
  all(@Query() { after }: ClosingCursor) {
    return this.reports.list(after);
  }

  @ApiOperation({ summary: 'Calcule et envoie le rapport de clôture d’une journée' })
  @ApiResponse({ status: 202, type: ClosingQueuedDto })
  @HttpCode(202)
  @Post()
  request(@Body() { businessDate }: ClosingRequestDto) {
    return this.reports.request(businessDate);
  }
}

@ApiBearerAuth()
@ApiTags('Caisse')
@ApiUnauthorizedResponse({ type: ErrorDto })
@Controller('api/registers')
export class RegistersController {
  constructor(private readonly reports: ReportsService) {}

  @ApiConflictResponse({ type: ErrorDto })
  @ApiOperation({
    description:
      'Couvre les ventes payées par l’utilisateur depuis sa clôture précédente, ou depuis le début de la journée du magasin. Le rapport est envoyé par mail à la direction et la session prend fin. Refusé avec 409 checkout_pending tant qu’un encaissement est en cours.',
    summary: 'Clôturer sa caisse',
  })
  @ApiResponse({ status: 202, type: RegisterClosedDto })
  @ApiResponse({ status: 503, type: ErrorDto })
  @HttpCode(202)
  @Post('close')
  @Requires('sales:sell')
  close(@CurrentActor() actor: Actor) {
    return this.reports.closeRegister(actor);
  }
}

@ApiBadRequestResponse({ type: ErrorDto })
@ApiBearerAuth()
@ApiNotFoundResponse({ type: ErrorDto })
@ApiTags('Catalogue et stock')
@ApiUnauthorizedResponse({ type: ErrorDto })
@Controller('api')
export class CatalogController {
  constructor(
    private readonly articles: ArticlesClient,
    private readonly stocks: StockClient,
  ) {}

  @ApiCreatedResponse({ type: ArticleDto })
  @Post('articles')
  @Requires('articles:write')
  create(@Body() product: ArticleCreateDto) {
    return this.articles.create(product);
  }

  @ApiOkResponse({ type: ArticleDto })
  @Get('articles/:gencod')
  find(@Param() { gencod }: GencodParam) {
    return this.articles.find(gencod);
  }

  @ApiOkResponse({ type: ImportedArticleDto })
  @ApiOperation({ summary: 'Importer un article Open Food Facts par GENCOD' })
  @ApiResponse({ status: 429, type: ErrorDto })
  @ApiResponse({ status: 503, type: ErrorDto })
  @HttpCode(200)
  @Post('articles/import')
  @Requires('articles:write')
  importArticle(@Body() { gencod }: ArticleImportDto) {
    return this.articles.import(gencod);
  }

  @ApiOkResponse({ type: StocksDto })
  @Get('stock')
  inventory(@Query() { after }: GencodCursor) {
    return this.stocks.list(after);
  }

  @ApiOkResponse({ type: ArticlesDto })
  @Get('articles')
  list(@Query() { after }: GencodCursor) {
    return this.articles.list(after);
  }

  @ApiOkResponse({ type: ArticlePreviewDto })
  @ApiOperation({ summary: 'Consulter une fiche Open Food Facts avant l’ajout au catalogue' })
  @ApiResponse({ status: 429, type: ErrorDto })
  @ApiResponse({ status: 503, type: ErrorDto })
  @Get('articles/:gencod/preview')
  @Requires('articles:write')
  previewArticle(@Param() { gencod }: GencodParam) {
    return this.articles.preview(gencod);
  }

  @ApiOperation({
    description:
      'Retire l’article et son stock. Les ventes passées gardent leurs lignes ; un panier ouvert qui le contient ne pourra plus être encaissé.',
    summary: 'Supprimer un article',
  })
  @ApiResponse({ status: 204 })
  @Delete('articles/:gencod')
  @HttpCode(204)
  @Requires('articles:write')
  remove(@Param() { gencod }: GencodParam) {
    return this.articles.remove(gencod);
  }

  @ApiOkResponse({ type: ArticleDto })
  @ApiOperation({ summary: 'Retrouver un GENCOD scanné dans le catalogue du magasin' })
  @HttpCode(200)
  @Post('articles/scan')
  scan(@Body() { gencod }: ArticleImportDto) {
    return this.articles.scan(gencod);
  }

  @ApiConflictResponse({ type: ErrorDto })
  @ApiOkResponse({ type: StockDto })
  @ApiOperation({
    description:
      'expectedOnHand reprend le stock affiché lors de la saisie. Si une vente ou une autre modification l’a changé entre-temps, la requête est refusée avec 409 stock_changed et rien n’est enregistré.',
    summary: 'Corriger le stock d’un article',
  })
  @Put('stock/:gencod')
  @Requires('stock:write')
  setStock(@Param() { gencod }: GencodParam, @Body() { expectedOnHand, onHand }: StockInputDto) {
    return this.stocks.set(gencod, onHand, expectedOnHand);
  }

  @ApiOkResponse({ type: StockDto })
  @Get('stock/:gencod')
  stock(@Param() { gencod }: GencodParam) {
    return this.stocks.find(gencod);
  }

  @ApiConflictResponse({ type: ErrorDto })
  @ApiOkResponse({ type: ArticleDto })
  @ApiOperation({
    description:
      'expected reprend la fiche affichée lors de la saisie. Si quelqu’un l’a modifiée entre-temps, la requête est refusée avec 409 article_changed et rien n’est enregistré.',
  })
  @Patch('articles/:gencod')
  @Requires('articles:write')
  update(@Param() { gencod }: GencodParam, @Body() patch: ArticlePatchDto) {
    return this.articles.update(gencod, patch);
  }
}

@ApiBearerAuth()
@ApiTags('Fidélité')
@Controller('api/loyalty-cards')
export class LoyaltyController {
  constructor(private readonly loyalty: LoyaltyService) {}

  @ApiCreatedResponse({ type: LoyaltyDto })
  @Post()
  @Requires('loyalty:create')
  create(@Body() input: LoyaltyInputDto) {
    return this.loyalty.create(input);
  }

  @ApiOkResponse({ schema: { format: 'binary', type: 'string' } })
  @ApiProduces('application/pdf')
  @Get(':code/document')
  @Requires('loyalty:create')
  async document(@Param() { code }: CodeParam) {
    return new StreamableFile(await this.loyalty.pdf(code), {
      disposition: `attachment; filename="carte-fidelite-${code}.pdf"`,
      type: 'application/pdf',
    });
  }

  @ApiOkResponse({ type: LoyaltyCardsDto })
  @Get()
  @Requires('loyalty:manage')
  list(@Query() { after }: LoyaltyCursor) {
    return this.loyalty.list(after);
  }

  @ApiResponse({ status: 204 })
  @Delete(':code')
  @HttpCode(204)
  @Requires('loyalty:manage')
  remove(@Param() { code }: CodeParam) {
    return this.loyalty.remove(code);
  }

  @ApiOkResponse({ type: LoyaltyCardDto })
  @Patch(':code')
  @Requires('loyalty:manage')
  update(@Param() { code }: CodeParam, @Body() input: LoyaltyUpdateDto) {
    return this.loyalty.update(code, input);
  }
}

@ApiBadRequestResponse({ type: ErrorDto })
@ApiBearerAuth()
@ApiConflictResponse({ type: ErrorDto })
@ApiNotFoundResponse({ type: ErrorDto })
@ApiTags('Caisse')
@ApiUnauthorizedResponse({ type: ErrorDto })
@Controller('api/checkouts')
@Requires('sales:sell', 'sales:read_all')
export class SalesController {
  constructor(private readonly sales: SalesService) {}

  @ApiCreatedResponse({ type: SaleDto })
  @Post()
  @Requires('sales:sell')
  create(@CurrentActor() actor: Actor) {
    return this.sales.create(actor);
  }

  @ApiOkResponse({ type: DeliveryDto })
  @Get(':id/documents/:type/email')
  delivery(@Param() { id, type }: DocumentParam, @CurrentActor() actor: Actor) {
    return this.sales.delivery(id, type, actor);
  }

  @ApiOkResponse({ schema: { format: 'binary', type: 'string' } })
  @ApiProduces('application/pdf')
  @Get(':id/documents/:type')
  async document(@Param() { id, type }: DocumentParam, @CurrentActor() actor: Actor) {
    const pdf = await this.sales.pdf(id, type, actor);
    return new StreamableFile(pdf, {
      disposition: `attachment; filename="${type}-${id}.pdf"`,
      type: 'application/pdf',
    });
  }

  @ApiOperation({
    summary: 'Planifier l’envoi SMTP. Consulter la même URL avec GET pour suivre le job.',
  })
  @ApiResponse({ status: 202, type: DeliveryDto })
  @HttpCode(202)
  @Post(':id/documents/:type/email')
  enqueue(
    @Param() { id, type }: DocumentParam,
    @Body() { recipientEmail }: DeliveryRequestDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.sales.enqueue(id, type, actor, recipientEmail);
  }

  @ApiOkResponse({ schema: { format: 'binary', type: 'string' } })
  @ApiOperation({
    summary: 'Ticket ESC/POS (80 mm) à transmettre à l’imprimante thermique du poste de caisse.',
  })
  @ApiProduces('application/octet-stream')
  @Get(':id/documents/ticket/escpos')
  async escpos(@Param() { id }: IdParam, @CurrentActor() actor: Actor) {
    return new StreamableFile(await this.sales.escpos(id, actor), {
      disposition: `attachment; filename="ticket-${id}.bin"`,
      type: 'application/octet-stream',
    });
  }

  @ApiOkResponse({ type: SaleDto })
  @ApiOperation({
    summary:
      'Encaisser la vente. Répéter le même corps pour obtenir le même résultat après une coupure.',
  })
  @ApiResponse({ status: 422, type: ErrorDto })
  @HttpCode(200)
  @Post(':id/finalize')
  @Requires('sales:sell')
  finalize(@Param() { id }: IdParam, @Body() body: PaymentDto, @CurrentActor() actor: Actor) {
    return this.sales.finalize(id, body, actor);
  }

  @ApiOkResponse({ type: SaleDto })
  @Get(':id')
  find(@Param() { id }: IdParam, @CurrentActor() actor: Actor) {
    return this.sales.find(id, actor);
  }

  @ApiOkResponse({ type: InvoiceDto })
  @Put(':id/invoice')
  @Requires('sales:sell')
  issueInvoice(@Param() { id }: IdParam, @Body() input: BillingDto, @CurrentActor() actor: Actor) {
    return this.sales.issueInvoice(id, input, actor);
  }

  @ApiOkResponse({ type: SaleDto })
  @Put(':id/loyalty-card')
  @Requires('sales:sell')
  link(@Param() { id }: IdParam, @Body() { code }: LoyaltyLinkDto, @CurrentActor() actor: Actor) {
    return this.sales.linkCard(id, code, actor);
  }

  @ApiOkResponse({ type: SalesDto })
  @Get()
  list(@Query() { after }: SaleCursor, @CurrentActor() actor: Actor) {
    return this.sales.list(actor, after);
  }

  @ApiOkResponse({ type: SaleDto })
  @Delete(':id/lines/:gencod')
  @Requires('sales:sell')
  removeLine(@Param() { gencod, id }: LineParam, @CurrentActor() actor: Actor) {
    return this.sales.removeLine(id, gencod, actor);
  }

  @ApiOkResponse({ type: SaleDto })
  @Put(':id/lines/:gencod')
  @Requires('sales:sell')
  setLine(
    @Param() { gencod, id }: LineParam,
    @Body() { quantity }: QuantityDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.sales.setLine(id, gencod, quantity, actor);
  }
}
