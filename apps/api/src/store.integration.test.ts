import sharp from 'sharp';
import { afterAll, beforeAll, expect, it } from 'vitest';

import type { Sale, StoreProfile } from '@checkoff/contracts';
import { Database } from '@checkoff/infra';
import { Migrations } from '@checkoff/service';

import type { TestApi } from './testing.js';
import { errorCode, startApi } from './testing.js';

let api: TestApi;
let admin: string;

beforeAll(async () => {
  api = await startApi('store', 5);
  admin = await api.login();
});

afterAll(async () => {
  await api.close();
});

it('gère la fiche magasin et conserve le logo et l’adresse du paiement sur le ticket', async () => {
  const identity = {
    address: '12 rue des Lilas\n75000 Paris',
    name: 'Épicerie des Lilas',
    taxId: 'FR00123456789',
  };
  const initial = await api.request('/api/store', { token: admin });
  expect(await initial.json()).toMatchObject({ logo: null, name: 'Checkoff test' });
  const login = { password: 'caissier-password', username: 'ticket.caisse' };
  await api.request('/api/users', { body: login, method: 'POST', token: admin });
  const cashier = await api.login(login.username, login.password);
  expect((await api.request('/api/store', { token: cashier })).status).toBe(403);

  const rejected = await api.request('/api/store', {
    body: { ...identity, logo: Buffer.from('pas une image').toString('base64') },
    method: 'PUT',
    token: admin,
  });
  expect(await errorCode(rejected)).toBe('invalid_logo');

  const image = await sharp({
    create: { background: '#112233', channels: 3, height: 32, width: 64 },
  })
    .jpeg()
    .toBuffer();
  const saved = await api.request('/api/store', {
    body: { ...identity, logo: image.toString('base64') },
    method: 'PUT',
    token: admin,
  });
  expect(saved.status).toBe(200);
  const profile = (await saved.json()) as StoreProfile;
  expect(profile).toMatchObject(identity);
  expect(profile.logo).toMatch(/^iVBORw0KGgo/u);

  const db = new Database();
  try {
    await new Migrations(db).onModuleInit();
    const { rows } = await db.pool.query<{ name: string }>(
      'SELECT name FROM schema_migrations ORDER BY name',
    );
    expect(rows.map(({ name }) => name)).toEqual([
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
    ]);
  } finally {
    await db.onApplicationShutdown();
  }
  const reloaded = await api.request('/api/store', { token: admin });
  expect(await reloaded.json()).toEqual(profile);

  const opened = await api.request('/api/checkouts', { method: 'POST', token: cashier });
  const sale = (await opened.json()) as Sale;
  const line = await api.request(`/api/checkouts/${sale.id}/lines/3760123456789`, {
    body: { quantity: 1 },
    method: 'PUT',
    token: cashier,
  });
  expect(line.status).toBe(200);
  const paid = await api.request(`/api/checkouts/${sale.id}/finalize`, {
    body: { method: 'card', tenderedCents: 240 },
    method: 'POST',
    token: cashier,
  });
  expect(paid.ok).toBe(true);

  const renamed = await api.request('/api/store', {
    body: { ...identity, address: '5 rue du Marché' },
    method: 'PUT',
    token: admin,
  });
  expect(await renamed.json()).toMatchObject({ address: '5 rue du Marché', logo: profile.logo });
  const removed = await api.request('/api/store', {
    body: { ...identity, address: '5 rue du Marché', logo: null },
    method: 'PUT',
    token: admin,
  });
  expect(await removed.json()).toMatchObject({ logo: null });

  const document = await api.request(`/api/checkouts/${sale.id}/documents/ticket`, {
    token: cashier,
  });
  expect(document.status).toBe(200);
  expect(api.pdf.payloads.at(-1)).toMatchObject({ seller: profile, type: 'ticket' });

  // Même ticket au format ESC/POS, pour l'imprimante thermique du poste de caisse.
  const printed = await api.request(`/api/checkouts/${sale.id}/documents/ticket/escpos`, {
    token: cashier,
  });
  expect(printed.status).toBe(200);
  expect(printed.headers.get('content-type')).toBe('application/octet-stream');
  expect([...new Uint8Array(await printed.arrayBuffer())].slice(0, 2)).toEqual([0x1b, 0x40]);
  expect(api.pdf.payloads.at(-1)).toMatchObject({ sale: { id: sale.id }, type: 'ticket' });
});
