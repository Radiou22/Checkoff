import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Module,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

import {
  articleCreate,
  articlePatch,
  gencod,
  importArticle,
  queryCursor,
} from '@checkoff/contracts';
import { Database } from '@checkoff/infra';
import { healthController, InternalGuard, Migrations, SharedRedis } from '@checkoff/service';

import { CatalogService, StockClient } from './catalog.js';
import { OpenFoodFactsService } from './open-food-facts.js';

class ArticleCreateDto extends createZodDto(articleCreate) {}
class ArticleImportDto extends createZodDto(importArticle) {}
class ArticlePatchDto extends createZodDto(articlePatch) {}
class GencodCursor extends createZodDto(queryCursor(gencod)) {}
class GencodParam extends createZodDto(z.object({ gencod })) {}

@Controller('internal/articles')
class ArticlesController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly openFoodFacts: OpenFoodFactsService,
  ) {}

  @Post()
  create(@Body() product: ArticleCreateDto) {
    return this.catalog.create(product);
  }

  @Get(':gencod')
  find(@Param() { gencod: code }: GencodParam) {
    return this.catalog.find(code);
  }

  @HttpCode(200)
  @Post('import')
  importArticle(@Body() { gencod: code }: ArticleImportDto) {
    return this.openFoodFacts.import(code);
  }

  @Get()
  list(@Query() { after }: GencodCursor) {
    return this.catalog.list(after);
  }

  @Get(':gencod/preview')
  preview(@Param() { gencod: code }: GencodParam) {
    return this.openFoodFacts.preview(code);
  }

  @HttpCode(200)
  @Post('scan')
  scan(@Body() { gencod: code }: ArticleImportDto) {
    return this.catalog.findScanned(code);
  }

  @Delete(':gencod')
  @HttpCode(204)
  remove(@Param() { gencod: code }: GencodParam) {
    return this.catalog.remove(code);
  }

  @Patch(':gencod')
  update(@Param() { gencod: code }: GencodParam, @Body() patch: ArticlePatchDto) {
    return this.catalog.update(code, patch);
  }
}

@Module({
  controllers: [healthController('articles'), ArticlesController],
  providers: [
    CatalogService,
    Database,
    Migrations,
    OpenFoodFactsService,
    SharedRedis,
    StockClient,
    { provide: APP_GUARD, useClass: InternalGuard },
  ],
})
export class ArticlesModule {}
