import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

import {
  article,
  articleCreate,
  articlePatch,
  articlePreview,
  billingDetails,
  businessDate,
  closingReport,
  closingReportQueued,
  closingReportRequest,
  code,
  delivery,
  deliveryRequest,
  documentType,
  errorEnvelope,
  gencod,
  importArticle,
  importedArticle,
  invoice,
  liveEvent,
  login,
  loyaltyCard,
  loyaltyInput,
  loyaltyLink,
  loyaltyResult,
  loyaltyUpdate,
  page,
  paymentInput,
  quantityInput,
  queryCursor,
  registerClosed,
  sale,
  saleSummary,
  session,
  stock,
  stockUpdate,
  storeProfile,
  storeUpdate,
  user,
  userInput,
  username,
  userUpdate,
  uuid,
} from '@checkoff/contracts';

export class LoginDto extends createZodDto(login) {}

export class SessionDto extends createZodDto(session) {}

export class UserDto extends createZodDto(user) {}

export class UserInputDto extends createZodDto(userInput) {}

export class UserUpdateDto extends createZodDto(userUpdate) {}

export class UsersDto extends createZodDto(page(user)) {}

export class UserCursor extends createZodDto(queryCursor(username)) {}

export class IdParam extends createZodDto(z.object({ id: uuid })) {}

export class ArticleDto extends createZodDto(article) {}

export class ArticleCreateDto extends createZodDto(articleCreate) {}

export class ArticleImportDto extends createZodDto(importArticle) {}

export class ArticlePreviewDto extends createZodDto(articlePreview) {}

export class ImportedArticleDto extends createZodDto(importedArticle) {}

export class ArticlesDto extends createZodDto(page(article)) {}

export class ArticlePatchDto extends createZodDto(articlePatch) {}

export class StockDto extends createZodDto(stock) {}

export class StocksDto extends createZodDto(page(stock)) {}

export class StockInputDto extends createZodDto(stockUpdate) {}

export class StoreProfileDto extends createZodDto(storeProfile) {}

export class StoreUpdateDto extends createZodDto(storeUpdate) {}

export class GencodCursor extends createZodDto(queryCursor(gencod)) {}

export class GencodParam extends createZodDto(z.object({ gencod })) {}

export class LoyaltyCardDto extends createZodDto(loyaltyCard) {}

export class LoyaltyCardsDto extends createZodDto(page(loyaltyCard)) {}

export class LoyaltyCursor extends createZodDto(queryCursor(code)) {}

export class LoyaltyInputDto extends createZodDto(loyaltyInput) {}

export class LoyaltyDto extends createZodDto(loyaltyResult) {}

export class LoyaltyUpdateDto extends createZodDto(loyaltyUpdate) {}

export class LoyaltyLinkDto extends createZodDto(loyaltyLink) {}

export class CodeParam extends createZodDto(z.object({ code })) {}

export class SaleDto extends createZodDto(sale) {}

export class SalesDto extends createZodDto(page(saleSummary)) {}

export class SaleCursor extends createZodDto(queryCursor(uuid)) {}

export class LineParam extends createZodDto(z.object({ gencod, id: uuid })) {}

export class DocumentParam extends createZodDto(z.object({ id: uuid, type: documentType })) {}

export class QuantityDto extends createZodDto(quantityInput) {}

export class PaymentDto extends createZodDto(paymentInput) {}

export class BillingDto extends createZodDto(billingDetails) {}

export class InvoiceDto extends createZodDto(invoice) {}

export class DeliveryRequestDto extends createZodDto(deliveryRequest) {}

export class DeliveryDto extends createZodDto(delivery) {}

export class ErrorDto extends createZodDto(errorEnvelope) {}

export class DeliveryEventDto extends createZodDto(liveEvent.options[0]) {}

export class StockEventDto extends createZodDto(liveEvent.options[1]) {}

export class ClosingReportsDto extends createZodDto(page(closingReport)) {}

export class ClosingCursor extends createZodDto(queryCursor(businessDate)) {}

export class ClosingRequestDto extends createZodDto(closingReportRequest) {}

export class ClosingQueuedDto extends createZodDto(closingReportQueued) {}

export class RegisterClosedDto extends createZodDto(registerClosed) {}
