import type { OnModuleInit } from '@nestjs/common';
import { Injectable } from '@nestjs/common';
import { readFile } from 'node:fs/promises';

import { Database } from '@checkoff/infra';

/** Historique unique de la base partagée. 001-init.sql est appliqué par l'image PostgreSQL. */
export const migrations = [
  '002-openfoodfacts',
  '003-store-settings',
  '004-product-photos',
  '005-service-boundaries',
  '006-payment-references',
  '007-article-deletion',
  '008-card-payments',
  '009-checkout-resumption',
  '010-checkout-attempt',
  '011-closing-reports',
  '012-register-closings',
  '013-loyalty-cards',
  '014-weighed-articles',
  '015-account-management',
  '016-store-roles',
  '017-loyalty-billing-address',
  '018-print-jobs',
  '019-customer-displays',
];

/**
 * Chaque service applique les migrations manquantes à son démarrage. Le verrou consultatif et la
 * table schema_migrations garantissent qu'une seule instance les exécute, une seule fois, même si
 * tous les services et leurs réplicas démarrent ensemble.
 */
@Injectable()
export class Migrations implements OnModuleInit {
  constructor(private readonly db: Database) {}

  async onModuleInit(): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock(520422)');
      await tx.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)');
      // L'adresse de facturation s'appelait 016-loyalty-billing-address avant de céder 016 aux
      // rôles. Renommer la ligne garde un historique exact, sans rendre le script SQL rejouable.
      await tx.query(
        `UPDATE schema_migrations SET name='017-loyalty-billing-address'
         WHERE name='016-loyalty-billing-address'`,
      );

      for (const migration of migrations) {
        const applied = await tx.query('SELECT 1 FROM schema_migrations WHERE name=$1', [
          migration,
        ]);
        if (applied.rowCount) continue;

        const file = new URL(`../../../infra/db/${migration}.sql`, import.meta.url);
        await tx.query(await readFile(file, 'utf8'));
        await tx.query('INSERT INTO schema_migrations (name) VALUES ($1)', [migration]);
      }
    });
  }
}
