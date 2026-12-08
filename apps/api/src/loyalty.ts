import { Injectable } from '@nestjs/common';

import { DomainError } from '@checkoff/contracts';
import { Database } from '@checkoff/infra';

/** Cartes de fidélité : elles appartiennent à la caisse, qui les associe aux ventes. */
@Injectable()
export class LoyaltyService {
  constructor(private readonly db: Database) {}

  async create(code: string, email: string) {
    const { rowCount } = await this.db.pool.query(
      'INSERT INTO loyalty_cards (code,email) VALUES ($1,$2) ON CONFLICT (code) DO NOTHING',
      [code, email],
    );
    if (!rowCount) throw new DomainError(409, 'loyalty_card_exists', 'Cette carte existe déjà.');
    return { code };
  }

  async remove(code: string): Promise<void> {
    await this.db.pool.query('DELETE FROM loyalty_cards WHERE code=$1', [code]);
  }

  async update(code: string, email: string) {
    const result = await this.db.pool.query('UPDATE loyalty_cards SET email=$2 WHERE code=$1', [
      code,
      email,
    ]);
    if (!result.rowCount)
      throw new DomainError(404, 'loyalty_card_not_found', 'Carte de fidélité inconnue.');
    return { code };
  }
}
