import type { OnModuleInit } from '@nestjs/common';
import { Injectable } from '@nestjs/common';
import { readFile } from 'node:fs/promises';

import { Database } from '@checkoff/infra';

const migrations = ['002-openfoodfacts', '003-store-settings', '004-product-photos'];

@Injectable()
export class DatabaseMigrations implements OnModuleInit {
  constructor(private readonly db: Database) {}

  async onModuleInit(): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock(520422)');
      await tx.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)');

      for (const migration of migrations) {
        const applied = await tx.query('SELECT 1 FROM schema_migrations WHERE name=$1', [
          migration,
        ]);
        if (applied.rowCount) continue;

        const file = new URL(`../../../infra/db/${migration}.sql`, import.meta.url);
        const sql = await readFile(file, 'utf8');
        await tx.query(sql);
        await tx.query('INSERT INTO schema_migrations (name) VALUES ($1)', [migration]);
      }

      await tx.query(
        `INSERT INTO store_settings (name,address,tax_id) VALUES ($1,$2,$3)
         ON CONFLICT (singleton) DO NOTHING`,
        [
          process.env.STORE_NAME?.trim().slice(0, 120) || 'Checkoff',
          process.env.STORE_ADDRESS?.trim().slice(0, 320) ?? '',
          process.env.STORE_TAX_ID?.trim().slice(0, 80) ?? '',
        ],
      );
    });
  }
}
