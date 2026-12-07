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

import type { Actor } from './auth.js';
import { Admin, AuthService, CurrentActor, Public } from './auth.js';
import { CatalogService } from './catalog.js';
import {
  ArticleCreateDto,
  ArticleDto,
  ArticleImportDto,
  ArticlePatchDto,
  ArticlePreviewDto,
  ArticlesDto,
  BillingDto,
  CodeParam,
  ConfigureArticleDto,
  DeliveryDto,
  DocumentParam,
  ErrorDto,
  GencodCursor,
  GencodParam,
  IdParam,
  ImportedArticleDto,
  InvoiceDto,
  LineParam,
  LoginDto,
  LoyaltyDto,
  LoyaltyInputDto,
  LoyaltyLinkDto,
  LoyaltyUpdateDto,
  PaymentDto,
  QuantityDto,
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
  UserStateDto,
} from './dtos.js';
import { OpenFoodFactsService } from './open-food-facts.js';
import { SalesService } from './sales.js';

@ApiBadRequestResponse({ type: ErrorDto })
@ApiTags('Authentification')
@ApiUnauthorizedResponse({ type: ErrorDto })
@Controller('api/auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @ApiCreatedResponse({ type: SessionDto })
  @Post('login')
  @Public()
  login(@Ip() ip: string, @Body() input: LoginDto) {
    return this.auth.login(ip, input);
  }

  @ApiBearerAuth()
  @ApiResponse({ status: 204 })
  @HttpCode(204)
  @Post('logout')
  logout(@CurrentActor() actor: Actor) {
    return this.auth.logout(actor);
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
  constructor(private readonly auth: AuthService) {}

  @ApiOkResponse({ type: UsersDto })
  @Get()
  all(@Query() { after }: UserCursor) {
    return this.auth.list(after);
  }

  @ApiCreatedResponse({ type: UserDto })
  @Post()
  create(@Body() input: UserInputDto) {
    return this.auth.create(input);
  }

  @ApiOkResponse({ type: UserDto })
  @Patch(':id')
  setActive(@Param() { id }: IdParam, @Body() { active }: UserStateDto) {
    return this.auth.setActive(id, active);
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
    private readonly catalog: CatalogService,
    private readonly openFoodFacts: OpenFoodFactsService,
  ) {}

  @Admin()
  @ApiOkResponse({ type: ArticleDto })
  @ApiOperation({
    description:
      'expectedOnHand reprend le stock affiché lors de la saisie. Si une vente ou une autre modification l’a changé entre-temps, la requête est refusée avec 409 stock_changed et rien n’est enregistré.',
    summary: 'Enregistrer le prix de vente, la TVA et le stock',
  })
  @ApiResponse({ status: 409, type: ErrorDto })
  @Put('articles/:gencod/configuration')
  configure(@Param() { gencod }: GencodParam, @Body() input: ConfigureArticleDto) {
    return this.catalog.configure(gencod, input);
  }

  @Admin()
  @ApiCreatedResponse({ type: ArticleDto })
  @Post('articles')
  create(@Body() product: ArticleCreateDto) {
    return this.catalog.create(product);
  }

  @ApiOkResponse({ type: ArticleDto })
  @Get('articles/:gencod')
  find(@Param() { gencod }: GencodParam) {
    return this.catalog.find(gencod);
  }

  @Admin()
  @ApiOkResponse({ type: ImportedArticleDto })
  @ApiOperation({ summary: 'Importer un article Open Food Facts par GENCOD' })
  @ApiResponse({ status: 429, type: ErrorDto })
  @ApiResponse({ status: 503, type: ErrorDto })
  @HttpCode(200)
  @Post('articles/import')
  importArticle(@Body() { gencod }: ArticleImportDto) {
    return this.openFoodFacts.import(gencod);
  }

  @ApiOkResponse({ type: StocksDto })
  @Get('stock')
  inventory(@Query() { after }: GencodCursor) {
    return this.catalog.inventory(after);
  }

  @ApiOkResponse({ type: ArticlesDto })
  @Get('articles')
  list(@Query() { after }: GencodCursor) {
    return this.catalog.list(after);
  }

  @Admin()
  @ApiOkResponse({ type: ArticlePreviewDto })
  @ApiOperation({ summary: 'Consulter une fiche Open Food Facts avant l’ajout au catalogue' })
  @ApiResponse({ status: 429, type: ErrorDto })
  @ApiResponse({ status: 503, type: ErrorDto })
  @Get('articles/:gencod/preview')
  previewArticle(@Param() { gencod }: GencodParam) {
    return this.openFoodFacts.preview(gencod);
  }

  @ApiOkResponse({ type: ArticleDto })
  @ApiOperation({ summary: 'Retrouver un GENCOD scanné dans le catalogue du magasin' })
  @HttpCode(200)
  @Post('articles/scan')
  scan(@Body() { gencod }: ArticleImportDto) {
    return this.catalog.findScanned(gencod);
  }

  @Admin()
  @ApiConflictResponse({ type: ErrorDto })
  @ApiOkResponse({ type: StockDto })
  @Put('stock/:gencod')
  setStock(@Param() { gencod }: GencodParam, @Body() { expectedOnHand, onHand }: StockInputDto) {
    return this.catalog.setStock(gencod, onHand, expectedOnHand);
  }

  @ApiOkResponse({ type: StockDto })
  @Get('stock/:gencod')
  stock(@Param() { gencod }: GencodParam) {
    return this.catalog.stock(gencod);
  }

  @Admin()
  @ApiOkResponse({ type: ArticleDto })
  @Patch('articles/:gencod')
  update(@Param() { gencod }: GencodParam, @Body() patch: ArticlePatchDto) {
    return this.catalog.update(gencod, patch);
  }
}

@ApiBearerAuth()
@ApiTags('Fidélité')
@Controller('api/loyalty-cards')
export class LoyaltyController {
  constructor(private readonly catalog: CatalogService) {}

  @ApiCreatedResponse({ type: LoyaltyDto })
  @Post()
  create(@Body() { code, email }: LoyaltyInputDto) {
    return this.catalog.createCard(code, email);
  }

  @Admin()
  @ApiResponse({ status: 204 })
  @Delete(':code')
  @HttpCode(204)
  remove(@Param() { code }: CodeParam) {
    return this.catalog.deleteCard(code);
  }

  @Admin()
  @ApiOkResponse({ type: LoyaltyDto })
  @Patch(':code')
  update(@Param() { code }: CodeParam, @Body() { email }: LoyaltyUpdateDto) {
    return this.catalog.updateCard(code, email);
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
  enqueue(@Param() { id, type }: DocumentParam, @CurrentActor() actor: Actor) {
    return this.sales.enqueue(id, type, actor);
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
