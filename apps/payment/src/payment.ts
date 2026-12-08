import { Body, Controller, HttpCode, Injectable, Module, Param, Post } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { createZodDto } from 'nestjs-zod';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';

import { DomainError, paymentRequest, uuid } from '@checkoff/contracts';
import { Database } from '@checkoff/infra';
import { healthController, InternalGuard, Migrations } from '@checkoff/service';

type PaymentRequest = z.infer<typeof paymentRequest>;
interface StoredAttempt {
  accepted: boolean;
  amountCents: number;
  changeCents: number;
  id: string;
  method: 'card';
  processedAt: Date;
  reference: string;
  tenderedCents: number;
}

class SaleParam extends createZodDto(z.object({ saleId: uuid })) {}
class PaymentRequestDto extends createZodDto(paymentRequest) {}

const attemptColumns = `id, method, amount_cents AS "amountCents", tendered_cents AS "tenderedCents",
  change_cents AS "changeCents", accepted, processed_at AS "processedAt", reference`;

/** Prestataire de carte simulé : l'autorisation porte exactement sur le montant de la vente. */
export function cardDecision(tenderedCents: number, amountCents: number): boolean {
  return tenderedCents === amountCents;
}

function present({ processedAt, ...attempt }: StoredAttempt) {
  return { ...attempt, processedAt: processedAt.toISOString() };
}

/**
 * Paiements par carte (prestataire simulé). Seul ce service lit et écrit payment_attempts : la
 * caisse lui soumet le montant à régler, puis annule le paiement si le stock manque au dernier
 * moment. Les espèces sont réglées par la caisse elle-même.
 */
@Injectable()
export class PaymentService {
  constructor(private readonly db: Database) {}

  /** Rejouer la même demande après une coupure renvoie le paiement déjà accepté. */
  async pay(input: PaymentRequest) {
    return this.db.transaction(async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock(520425, hashtext($1))', [input.saleId]);
      const {
        rows: [accepted],
      } = await tx.query<StoredAttempt>(
        `SELECT ${attemptColumns} FROM payment_attempts
         WHERE sale_id=$1 AND method='card' AND accepted AND voided_at IS NULL`,
        [input.saleId],
      );
      if (accepted) {
        if (
          accepted.tenderedCents !== input.tenderedCents ||
          accepted.amountCents !== input.amountCents
        ) {
          throw new DomainError(
            409,
            'payment_attempt_conflict',
            'La vente est déjà payée avec un autre montant ou mode.',
          );
        }
        return present(accepted);
      }

      const authorized = cardDecision(input.tenderedCents, input.amountCents);
      const {
        rows: [attempt],
      } = await tx.query<StoredAttempt>(
        `INSERT INTO payment_attempts
           (sale_id, method, amount_cents, tendered_cents, change_cents, accepted, reference)
         VALUES ($1,'card',$2,$3,0,$4,$5) RETURNING ${attemptColumns}`,
        [
          input.saleId,
          input.amountCents,
          input.tenderedCents,
          authorized,
          // Référence remise au client, comme celle d'un prestataire de paiement.
          `PAY-${randomBytes(6).toString('hex').toUpperCase()}`,
        ],
      );
      if (!attempt) throw new Error('Payment attempt was not registered.');
      return present(attempt);
    });
  }

  /**
   * Compensation : annule le paiement accepté d'une vente qui n'a pas pu être finalisée. La caisse
   * l'appelle par vente, sans connaître l'identifiant du paiement (sa réponse a pu se perdre) ;
   * rejouer l'appel, ou l'appeler sans paiement accepté, ne change rien.
   */
  async void(saleId: string): Promise<void> {
    await this.db.pool.query(
      `UPDATE payment_attempts SET voided_at=now()
       WHERE sale_id=$1 AND accepted AND voided_at IS NULL`,
      [saleId],
    );
  }
}

@Controller('internal/payments')
class PaymentController {
  constructor(private readonly payments: PaymentService) {}

  @HttpCode(200)
  @Post()
  pay(@Body() input: PaymentRequestDto) {
    return this.payments.pay(input);
  }

  @HttpCode(204)
  @Post('sales/:saleId/void')
  void(@Param() { saleId }: SaleParam) {
    return this.payments.void(saleId);
  }
}

@Module({
  controllers: [healthController('payment'), PaymentController],
  providers: [
    Database,
    Migrations,
    PaymentService,
    { provide: APP_GUARD, useClass: InternalGuard },
  ],
})
export class PaymentModule {}
