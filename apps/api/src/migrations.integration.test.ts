import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { Database } from '@checkoff/infra';
import { Migrations, migrations } from '@checkoff/service';
import { resetDatabase } from '@checkoff/testing';

let db: Database;

async function apply(migration: string): Promise<void> {
  const file = new URL(`../../../infra/db/${migration}.sql`, import.meta.url);
  await db.pool.query(await readFile(file, 'utf8'));
}

/**
 * Reproduit une base migrée avant la renumérotation : l'adresse de facturation y est enregistrée
 * sous 016-loyalty-billing-address, et les rôles du magasin ne sont pas encore appliqués.
 */
beforeAll(async () => {
  await resetDatabase('migrations');
  db = new Database();
  await db.pool.query('CREATE TABLE schema_migrations (name text PRIMARY KEY)');
  for (const migration of migrations) {
    if (migration === '016-store-roles') continue;
    await apply(migration);
    const name =
      migration === '017-loyalty-billing-address' ? '016-loyalty-billing-address' : migration;
    await db.pool.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
  }
});

afterAll(async () => {
  await db.onApplicationShutdown();
});

it('reprend une base qui a appliqué l’adresse de facturation sous son ancien numéro', async () => {
  await new Migrations(db).onModuleInit();

  const { rows } = await db.pool.query<{ name: string }>(
    'SELECT name FROM schema_migrations ORDER BY name',
  );
  expect(rows.map(({ name }) => name)).toEqual(migrations);
  // Le rôle gérant n'existe qu'une fois 016-store-roles appliquée.
  await db.pool.query(
    `INSERT INTO accounts (username, role, salt, password_hash)
     VALUES ('gerant', 'manager', '\\x00', '\\x00')`,
  );
});
