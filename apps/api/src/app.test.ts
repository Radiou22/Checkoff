import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { testEnvironment } from '@checkoff/testing';

import type { TestApi } from './testing.js';
import { errorCode, startApi } from './testing.js';

let api: TestApi;
let admin: string;

beforeAll(async () => {
  api = await startApi('app', 1);
  admin = await api.login();
});

afterAll(async () => {
  await api.close();
});

describe('exploitation', () => {
  it('signale l’état de PostgreSQL et Redis', async () => {
    const response = await api.request('/health');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ service: 'api', status: 'ok' });
  });

  it('expose les compteurs Prometheus communs aux réplicas', async () => {
    const response = await api.request('/metrics');
    expect(response.headers.get('content-type')).toContain('text/plain');
    expect(await response.text()).toContain('checkoff_sales_paid 0');
  });

  it('publie la spécification OpenAPI avec l’authentification Bearer', async () => {
    const response = await api.request('/docs/openapi.json');
    const spec = (await response.json()) as {
      components: { securitySchemes: object };
      paths: Record<string, unknown>;
    };
    expect(Object.keys(spec.paths)).toContain('/api/checkouts/{id}/finalize');
    expect(spec.components.securitySchemes).toHaveProperty('bearer');
  });

  it('ajoute les en-têtes de sécurité et l’instance sur les routes de l’API', async () => {
    const response = await api.request('/api/articles', { token: admin });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-checkoff-instance')).toBeTruthy();
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('x-powered-by')).toBeNull();
  });

  it('répond avec une enveloppe d’erreur pour une route inconnue ou une saisie invalide', async () => {
    expect(await errorCode(await api.request('/api/inconnue', { token: admin }))).toBe(
      'route_not_found',
    );
    const invalid = await api.request('/api/articles/abc', { token: admin });
    expect(invalid.status).toBe(400);
    expect(await errorCode(invalid)).toBe('invalid_input');
  });
});

describe('authentification et rôles', () => {
  it('refuse les requêtes sans jeton ou avec un jeton falsifié', async () => {
    expect(await errorCode(await api.request('/api/articles'))).toBe('auth_required');
    expect(await errorCode(await api.request('/api/articles', { token: 'faux.jeton.jwt' }))).toBe(
      'invalid_session',
    );
  });

  it('ignore un acteur qui ne vient pas de la passerelle', async () => {
    const forged = Buffer.from(
      JSON.stringify({
        id: '00000000-0000-4000-8000-000000000000',
        role: 'admin',
        sessionId: '00000000-0000-4000-8000-000000000001',
        username: 'pirate',
      }),
    ).toString('base64url');
    const attempts: Record<string, string>[] = [
      { 'x-checkoff-actor': forged },
      { 'x-checkoff-actor': forged, 'x-checkoff-internal': 'x'.repeat(40) },
      { 'x-checkoff-actor': 'pas-du-json', 'x-checkoff-internal': testEnvironment.INTERNAL_TOKEN },
    ];
    for (const headers of attempts) {
      const direct = await fetch(`${api.url}/api/users`, { headers });
      expect(await errorCode(direct)).toBe('auth_required');
    }
  });

  it('refuse un mot de passe incorrect sans révéler si le compte existe', async () => {
    for (const username of ['admin', 'inconnu']) {
      const response = await api.request('/api/auth/login', {
        body: { password: 'mauvais-mot-de-passe', username },
        method: 'POST',
      });
      expect(response.status).toBe(401);
      expect(await errorCode(response)).toBe('invalid_credentials');
    }
  });

  it('répond le même refus quel que soit le format de l’identifiant ou du mot de passe', async () => {
    for (const body of [
      { password: 'mauvais-mot-de-passe', username: 'a' },
      { password: '', username: 'admin' },
      { password: 'x', username: ' Nom avec espaces ' },
    ]) {
      const response = await api.request('/api/auth/login', { body, method: 'POST' });
      expect(response.status).toBe(401);
      expect(await errorCode(response)).toBe('invalid_credentials');
    }
    // Un corps qui n'est pas une saisie de formulaire reste une requête invalide.
    const malformed = await api.request('/api/auth/login', {
      body: { username: 'admin' },
      method: 'POST',
    });
    expect(await errorCode(malformed)).toBe('invalid_input');
  });

  it('décrit la session courante', async () => {
    const response = await api.request('/api/auth/me', { token: admin });
    expect(await response.json()).toMatchObject({ role: 'admin', username: 'admin' });
  });

  it('crée un caissier, lui interdit les routes d’administration puis révoque ses sessions', async () => {
    const created = await api.request('/api/users', {
      body: { password: 'caissier-password', username: 'Caissier.Un' },
      method: 'POST',
      token: admin,
    });
    expect(created.status).toBe(201);
    const cashier = (await created.json()) as { id: string; role: string; username: string };
    expect(cashier).toMatchObject({ role: 'cashier', username: 'caissier.un' });

    const duplicate = await api.request('/api/users', {
      body: { password: 'caissier-password', username: 'caissier.un' },
      method: 'POST',
      token: admin,
    });
    expect(await errorCode(duplicate)).toBe('user_exists');

    const token = await api.login('caissier.un', 'caissier-password');
    const forbidden = await api.request('/api/users', { token });
    expect(forbidden.status).toBe(403);
    expect(await errorCode(forbidden)).toBe('permission_required');

    const list = await api.request('/api/users', { token: admin });
    const page = (await list.json()) as { items: { username: string }[]; nextAfter: null };
    expect(page.items.map((user) => user.username)).toEqual(['admin', 'caissier.un']);

    const disabled = await api.request(`/api/users/${cashier.id}`, {
      body: { active: false },
      method: 'PATCH',
      token: admin,
    });
    expect(await disabled.json()).toMatchObject({ active: false });
    expect(await errorCode(await api.request('/api/auth/me', { token }))).toBe('invalid_session');

    const removed = await api.request(`/api/users/${cashier.id}`, {
      method: 'DELETE',
      token: admin,
    });
    expect(removed.status).toBe(204);
    const remaining = await api.request('/api/users', { token: admin });
    expect(await remaining.json()).toMatchObject({ items: [{ username: 'admin' }] });
  });

  it('interdit à un administrateur de se retirer l’accès', async () => {
    const me = (await (await api.request('/api/auth/me', { token: admin })).json()) as {
      id: string;
    };
    for (const body of [{ active: false }, { role: 'cashier' }]) {
      const response = await api.request(`/api/users/${me.id}`, {
        body,
        method: 'PATCH',
        token: admin,
      });
      expect(response.status).toBe(409);
      expect(await errorCode(response)).toBe('self_account');
    }
    const removed = await api.request(`/api/users/${me.id}`, { method: 'DELETE', token: admin });
    expect(await errorCode(removed)).toBe('self_account');
    const unknown = await api.request('/api/users/6e17c002-fd9d-4271-8204-a19aad5813bc', {
      body: { active: true },
      method: 'PATCH',
      token: admin,
    });
    expect(await errorCode(unknown)).toBe('user_not_found');
  });

  it('donne à chaque rôle ses seuls droits et limite le gérant aux comptes des employés', async () => {
    const password = 'role-test-password';
    const ids: string[] = [];
    async function account(token: string, username: string, role: string) {
      return api.request('/api/users', {
        body: { password, role, username },
        method: 'POST',
        token,
      });
    }
    for (const [username, role] of [
      ['gerant.test', 'manager'],
      ['stock.test', 'stock_keeper'],
      ['compta.test', 'accountant'],
    ] as const) {
      const created = await account(admin, username, role);
      expect(created.status).toBe(201);
      ids.push(((await created.json()) as { id: string }).id);
    }
    const manager = await api.login('gerant.test', password);
    const stockKeeper = await api.login('stock.test', password);
    const accountant = await api.login('compta.test', password);

    for (const role of ['admin', 'manager']) {
      const refused = await account(manager, 'interdit.test', role);
      expect(refused.status).toBe(403);
      expect(await errorCode(refused)).toBe('role_not_assignable');
    }
    const hired = await account(manager, 'employe.test', 'cashier');
    expect(hired.status).toBe(201);
    const employee = (await hired.json()) as { id: string };
    ids.push(employee.id);
    const promoted = await api.request(`/api/users/${employee.id}`, {
      body: { role: 'manager' },
      method: 'PATCH',
      token: manager,
    });
    expect(await errorCode(promoted)).toBe('role_not_assignable');
    const moved = await api.request(`/api/users/${employee.id}`, {
      body: { role: 'front_desk' },
      method: 'PATCH',
      token: manager,
    });
    expect(await moved.json()).toMatchObject({ role: 'front_desk' });
    const me = (await (await api.request('/api/auth/me', { token: admin })).json()) as {
      id: string;
    };
    const owner = await api.request(`/api/users/${me.id}`, {
      body: { password: 'nouveau-mot-de-passe' },
      method: 'PATCH',
      token: manager,
    });
    expect(await errorCode(owner)).toBe('role_not_assignable');
    expect(await errorCode(await api.request('/api/store', { token: manager }))).toBe(
      'permission_required',
    );

    const refusedByRole = [
      [stockKeeper, 'POST', '/api/checkouts'],
      [stockKeeper, 'GET', '/api/checkouts'],
      [stockKeeper, 'GET', '/api/users'],
      [accountant, 'POST', '/api/checkouts'],
      [accountant, 'GET', '/api/loyalty-cards'],
    ] as const;
    for (const [token, method, path] of refusedByRole) {
      const response = await api.request(path, { method, token });
      expect(response.status).toBe(403);
      expect(await errorCode(response)).toBe('permission_required');
    }
    expect((await api.request('/api/stock', { token: stockKeeper })).status).toBe(200);
    expect((await api.request('/api/checkouts', { token: accountant })).status).toBe(200);
    expect((await api.request('/api/reports/closing', { token: accountant })).status).toBe(200);

    for (const id of ids)
      expect(
        (await api.request(`/api/users/${id}`, { method: 'DELETE', token: admin })).status,
      ).toBe(204);
  });

  it('révoque le jeton à la déconnexion sur toutes les instances', async () => {
    const token = await api.login();
    expect((await api.request('/api/auth/logout', { method: 'POST', token })).status).toBe(204);
    expect(await errorCode(await api.request('/api/auth/me', { token }))).toBe('invalid_session');
  });

  it('limite les tentatives de connexion par adresse grâce à Redis', async () => {
    let status = 0;
    // La clé Redis change chaque minute : on laisse de la marge si la minute bascule pendant la boucle.
    for (let attempt = 0; attempt < 40 && status !== 429; attempt += 1) {
      const response = await api.request('/api/auth/login', {
        body: { password: 'mauvais-mot-de-passe', username: 'admin' },
        method: 'POST',
      });
      status = response.status;
    }
    expect(status).toBe(429);
  });
});
