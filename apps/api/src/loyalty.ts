import { Injectable } from '@nestjs/common';
import { randomInt } from 'node:crypto';

import type {
  LoyaltyCard,
  LoyaltyCardDocument,
  LoyaltyInput,
  LoyaltyUpdate,
} from '@checkoff/contracts';
import { DomainError, loyaltyBarcode, loyaltyBarcodePrefix } from '@checkoff/contracts';
import type { Queryable } from '@checkoff/infra';
import { Database, renderLoyaltyCard } from '@checkoff/infra';

interface Card {
  code: string;
  id: string;
}

const cardColumns = `code, email, first_name AS "firstName", last_name AS "lastName",
  billing_address AS "billingAddress"`;

/** Le formulaire envoie une chaîne vide pour une carte sans adresse de facturation. */
function storedAddress(address: null | string | undefined): null | string {
  return address || null;
}

export async function findCard(db: Queryable, code: string): Promise<Card | undefined> {
  const { rows } = await db.query<Card>(
    `SELECT c.id, c.code FROM loyalty_cards c
     WHERE c.code=$1 OR c.id=(SELECT card_id FROM loyalty_card_aliases WHERE code=$1)
     FOR KEY SHARE OF c`,
    [code],
  );

  return rows[0];
}

function duplicateEmail(): DomainError {
  return new DomainError(
    409,
    'loyalty_card_exists',
    'Une carte de fidélité existe déjà pour cet e-mail.',
  );
}

@Injectable()
export class LoyaltyService {
  constructor(private readonly db: Database) {}

  async create({ billingAddress, email, firstName, lastName }: LoyaltyInput) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const leading = randomInt(1_000_000_000).toString().padStart(9, '0');
      const trailing = randomInt(1_000_000_000).toString().padStart(9, '0');
      const code = loyaltyBarcodePrefix + leading + trailing;

      try {
        const { rowCount } = await this.db.pool.query(
          `INSERT INTO loyalty_cards (code, email, first_name, last_name, billing_address)
           SELECT $1, $2, $3, $4, $5
           WHERE NOT EXISTS (SELECT 1 FROM loyalty_card_aliases WHERE code=$1)
           ON CONFLICT (code) DO NOTHING`,
          [code, email, firstName, lastName, storedAddress(billingAddress)],
        );
        if (rowCount) return { code };
      } catch (error) {
        this.rethrowDuplicateEmail(error);
      }
    }

    throw new DomainError(
      503,
      'loyalty_code_unavailable',
      'Réessaie de créer la carte de fidélité.',
    );
  }

  async list(after?: string) {
    const { rows } = await this.db.pool.query<LoyaltyCard>(
      `SELECT ${cardColumns}
       FROM loyalty_cards WHERE ($1::text IS NULL OR code > $1) ORDER BY code LIMIT 101`,
      [after ?? null],
    );
    const items = rows.slice(0, 100);

    return { items, nextAfter: rows.length > 100 ? (items.at(-1)?.code ?? null) : null };
  }

  async pdf(code: string): Promise<Buffer> {
    const { rows } = await this.db.pool.query<LoyaltyCardDocument>(
      `SELECT code, first_name AS "firstName", last_name AS "lastName"
       FROM loyalty_cards WHERE code=$1 AND first_name IS NOT NULL AND last_name IS NOT NULL`,
      [code],
    );
    const card = rows[0];

    if (!card || !loyaltyBarcode.safeParse(code).success) {
      throw new DomainError(
        404,
        'loyalty_card_not_found',
        'Document de carte de fidélité introuvable.',
      );
    }

    return renderLoyaltyCard(card);
  }

  async remove(code: string): Promise<void> {
    const card = await findCard(this.db.pool, code);
    if (card) await this.db.pool.query('DELETE FROM loyalty_cards WHERE id=$1', [card.id]);
  }

  async update(code: string, { billingAddress, email, firstName, lastName }: LoyaltyUpdate) {
    const card = await findCard(this.db.pool, code);
    if (!card) throw new DomainError(404, 'loyalty_card_not_found', 'Carte de fidélité inconnue.');

    try {
      const { rows } = await this.db.pool.query<LoyaltyCard>(
        `UPDATE loyalty_cards SET email=$2,
           first_name=coalesce($3, first_name), last_name=coalesce($4, last_name),
           billing_address=CASE WHEN $5 THEN $6 ELSE billing_address END
         WHERE id=$1 RETURNING ${cardColumns}`,
        [
          card.id,
          email,
          firstName ?? null,
          lastName ?? null,
          billingAddress !== undefined,
          storedAddress(billingAddress),
        ],
      );
      const updated = rows[0];
      if (!updated)
        throw new DomainError(404, 'loyalty_card_not_found', 'Carte de fidélité inconnue.');

      return updated;
    } catch (error) {
      this.rethrowDuplicateEmail(error);
    }
  }

  private rethrowDuplicateEmail(error: unknown): never {
    if (
      typeof error === 'object' &&
      error &&
      'constraint' in error &&
      error.constraint === 'loyalty_cards_email_unique'
    ) {
      throw duplicateEmail();
    }

    throw error;
  }
}
