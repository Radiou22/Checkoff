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

import { DomainError } from '@checkoff/contracts';

import type { Actor } from './auth.js';
import { Admin, CurrentActor, Public } from './auth.js';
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

@Admin()
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ErrorDto })
@ApiTags('Utilisateurs')
@Controller('api/users')
export class UsersController {
  constructor(private readonly users: UsersClient) {}

  @ApiOkResponse({ type: UsersDto })
  @Get()
  all(@Query() { after }: UserCursor) {
    return this.users.list(after);
  }

  @ApiCreatedResponse({ type: UserDto })
  @Post()
  create(@Body() input: UserInputDto) {
    return this.users.create(input);
  }

  /** Un administrateur ne peut pas se supprimer lui-même. */
  @ApiConflictResponse({ type: ErrorDto })
  @ApiNotFoundResponse({ type: ErrorDto })
  @ApiResponse({ status: 204 })
  @Delete(':id')
  @HttpCode(204)
  remove(@CurrentActor() actor: Actor, @Param() { id }: IdParam) {
    if (id === actor.id)
      throw new DomainError(409, 'self_account', 'Tu ne peux pas supprimer ton propre compte.');

    return this.users.remove(id);
  }

  /** Un administrateur ne peut ni se désactiver, ni se retirer ses propres droits. */
  @ApiConflictResponse({ type: ErrorDto })
  @ApiNotFoundResponse({ type: ErrorDto })
  @ApiOkResponse({ type: UserDto })
  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param() { id }: IdParam, @Body() changes: UserUpdateDto) {
    const losesAccess = changes.active === false || changes.role === 'cashier';
    if (id === actor.id && losesAccess)
      throw new DomainError(
        409,
        'self_account',
        'Tu ne peux pas désactiver ton propre compte ni retirer tes droits d’administrateur.',
      );

    return this.users.update(id, changes);
  }
}

@Admin()
@ApiBadRequestResponse({ type: ErrorDto })
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ErrorDto })
@ApiTags('Rapports')
@ApiUnauthorizedResponse({ type: ErrorDto })
@Controller('api/reports/closing')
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

  @Admin()
  @ApiCreatedResponse({ type: ArticleDto })
  @Post('articles')
  create(@Body() product: ArticleCreateDto) {
    return this.articles.create(product);
  }

  @ApiOkResponse({ type: ArticleDto })
  @Get('articles/:gencod')
  find(@Param() { gencod }: GencodParam) {
    return this.articles.find(gencod);
  }

  @Admin()
  @ApiOkResponse({ type: ImportedArticleDto })
  @ApiOperation({ summary: 'Importer un article Open Food Facts par GENCOD' })
  @ApiResponse({ status: 429, type: ErrorDto })
  @ApiResponse({ status: 503, type: ErrorDto })
  @HttpCode(200)
  @Post('articles/import')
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

  @Admin()
  @ApiOkResponse({ type: ArticlePreviewDto })
  @ApiOperation({ summary: 'Consulter une fiche Open Food Facts avant l’ajout au catalogue' })
  @ApiResponse({ status: 429, type: ErrorDto })
  @ApiResponse({ status: 503, type: ErrorDto })
  @Get('articles/:gencod/preview')
  previewArticle(@Param() { gencod }: GencodParam) {
    return this.articles.preview(gencod);
  }

  @Admin()
  @ApiOperation({
    description:
      'Retire l’article et son stock. Les ventes passées gardent leurs lignes ; un panier ouvert qui le contient ne pourra plus être encaissé.',
    summary: 'Supprimer un article',
  })
  @ApiResponse({ status: 204 })
  @Delete('articles/:gencod')
  @HttpCode(204)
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

  @Admin()
  @ApiConflictResponse({ type: ErrorDto })
  @ApiOkResponse({ type: StockDto })
  @ApiOperation({
    description:
      'expectedOnHand reprend le stock affiché lors de la saisie. Si une vente ou une autre modification l’a changé entre-temps, la requête est refusée avec 409 stock_changed et rien n’est enregistré.',
    summary: 'Corriger le stock d’un article',
  })
  @Put('stock/:gencod')
  setStock(@Param() { gencod }: GencodParam, @Body() { expectedOnHand, onHand }: StockInputDto) {
    return this.stocks.set(gencod, onHand, expectedOnHand);
  }

  @ApiOkResponse({ type: StockDto })
  @Get('stock/:gencod')
  stock(@Param() { gencod }: GencodParam) {
    return this.stocks.find(gencod);
  }

  @Admin()
  @ApiOkResponse({ type: ArticleDto })
  @Patch('articles/:gencod')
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
  create(@Body() input: LoyaltyInputDto) {
    return this.loyalty.create(input);
  }

  @ApiOkResponse({ schema: { format: 'binary', type: 'string' } })
  @ApiProduces('application/pdf')
  @Get(':code/document')
  async document(@Param() { code }: CodeParam) {
    return new StreamableFile(await this.loyalty.pdf(code), {
      disposition: `attachment; filename="carte-fidelite-${code}.pdf"`,
      type: 'application/pdf',
    });
  }

  @Admin()
  @ApiOkResponse({ type: LoyaltyCardsDto })
  @Get()
  list(@Query() { after }: LoyaltyCursor) {
    return this.loyalty.list(after);
  }

  @Admin()
  @ApiResponse({ status: 204 })
  @Delete(':code')
  @HttpCode(204)
  remove(@Param() { code }: CodeParam) {
    return this.loyalty.remove(code);
  }

  @Admin()
  @ApiOkResponse({ type: LoyaltyCardDto })
  @Patch(':code')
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
export class SalesController {
  constructor(private readonly sales: SalesService) {}

  @ApiCreatedResponse({ type: SaleDto })
  @Post()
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

  @ApiOkResponse({ type: SaleDto })
  @ApiOperation({
    summary:
      'Encaisser la vente. Répéter le même corps pour obtenir le même résultat après une coupure.',
  })
  @ApiResponse({ status: 422, type: ErrorDto })
  @HttpCode(200)
  @Post(':id/finalize')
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
  issueInvoice(@Param() { id }: IdParam, @Body() input: BillingDto, @CurrentActor() actor: Actor) {
    return this.sales.issueInvoice(id, input, actor);
  }

  @ApiOkResponse({ type: SaleDto })
  @Put(':id/loyalty-card')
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
  removeLine(@Param() { gencod, id }: LineParam, @CurrentActor() actor: Actor) {
    return this.sales.removeLine(id, gencod, actor);
  }

  @ApiOkResponse({ type: SaleDto })
  @Put(':id/lines/:gencod')
  setLine(
    @Param() { gencod, id }: LineParam,
    @Body() { quantity }: QuantityDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.sales.setLine(id, gencod, quantity, actor);
  }
}
