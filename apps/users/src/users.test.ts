import 'reflect-metadata';
import { Redis } from 'ioredis';
import { createHash } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Actor, User } from '@checkoff/contracts';
import { actorHeader, displayHeader, printerHeader } from '@checkoff/contracts';
import type { TestService } from '@checkoff/service/testing';
import { errorCode, startTestService } from '@checkoff/service/testing';
import { resetDatabase, resetRedis, testEnvironment } from '@checkoff/testing';

import { UsersModule } from './users.js';

let users: TestService;
const admin = {
  password: testEnvironment.ADMIN_PASSWORD,
  username: testEnvironment.ADMIN_USERNAME,
};

function login(credentials = admin, ip = '192.0.2.1') {
  return users.request('/internal/sessions', { body: { ...credentials, ip }, method: 'POST' });
}

async function token(credentials = admin): Promise<string> {
  const response = await login(credentials);
  expect(response.status).toBe(201);
  return ((await response.json()) as { token: string }).token;
}

/**
 * Vérification demandée par la passerelle (forward_auth), avec l'en-tête Authorization reçu et
 * l'adresse demandée par le client.
 */
function verify(value: string, scheme = 'Bearer', uri = '/api/checkouts') {
  return users.request('/internal/forward-auth', {
    headers: { authorization: `${scheme} ${value}`, 'x-forwarded-uri': uri },
  });
}

function decoded(response: Response, header: string): unknown {
  return JSON.parse(Buffer.from(response.headers.get(header) ?? '', 'base64url').toString('utf8'));
}

function tokenHash(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

beforeAll(async () => {
  Object.assign(process.env, testEnvironment);
  await resetDatabase('users');
  await resetRedis(6);
  users = await startTestService(UsersModule);
});

afterAll(async () => {
  await users.close();
});

describe('service users', () => {
  it('répond à /health sans jeton mais refuse les routes internes sans le secret partagé', async () => {
    const health = await users.request('/health', { token: null });
    expect(await health.json()).toMatchObject({ service: 'users', status: 'ok' });
    expect(await errorCode(await users.request('/internal/users', { token: null }))).toBe(
      'internal_auth_required',
    );
    const forged = await users.request('/internal/users', { token: 'x'.repeat(40) });
    expect(forged.status).toBe(401);
  });

  it('crée l’administrateur au démarrage, ouvre une session et vérifie son jeton', async () => {
    const value = await token();
    const checked = await verify(value);
    const actor = (await checked.json()) as Actor;
    expect(actor).toMatchObject({ role: 'admin', username: admin.username });
    const header = checked.headers.get(actorHeader) ?? '';
    expect(JSON.parse(Buffer.from(header, 'base64url').toString('utf8'))).toEqual(actor);
    expect(await errorCode(await verify(value, 'Basic'))).toBe('auth_required');
    expect(actor.sessionId).toMatch(/^[\da-f-]{36}$/u);

    const ended = await users.request(`/internal/sessions/${actor.sessionId}`, {
      method: 'DELETE',
    });
    expect(ended.status).toBe(204);
    expect(await errorCode(await verify(value))).toBe('invalid_session');
    expect(await errorCode(await verify('pas.un.jeton'))).toBe('invalid_session');
  });

  it('garde la session une minute dans Redis et la révoque dès la déconnexion', async () => {
    const value = await token();
    const actor = (await (await verify(value)).json()) as Actor;
    const redis = new Redis(process.env.REDIS_URL ?? '');
    const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    const key = `checkoff:session:${actor.sessionId}`;
    try {
      expect(JSON.parse((await redis.get(key)) ?? '')).toEqual(actor);
      expect(await redis.ttl(key)).toBeLessThanOrEqual(60);

      // Session en cache : la vérification ne relit pas PostgreSQL pendant une minute.
      await db.query('DELETE FROM sessions WHERE id=$1', [actor.sessionId]);
      expect((await verify(value)).status).toBe(200);

      // Une entrée illisible ou d'un autre compte est ignorée : PostgreSQL tranche.
      await redis.set(key, JSON.stringify({ ...actor, id: actor.sessionId }));
      expect(await errorCode(await verify(value))).toBe('invalid_session');

      const other = await token();
      const otherActor = (await (await verify(other)).json()) as Actor;
      await users.request(`/internal/sessions/${otherActor.sessionId}`, { method: 'DELETE' });
      expect(await redis.get(`checkoff:session:${otherActor.sessionId}`)).toBe('revoked');
      expect(await errorCode(await verify(other))).toBe('invalid_session');
    } finally {
      redis.disconnect();
      await db.end();
    }
  });

  it('refuse un mot de passe incorrect, un compte inconnu et une saisie invalide', async () => {
    expect(await errorCode(await login({ ...admin, password: 'mauvais-mot-de-passe' }))).toBe(
      'invalid_credentials',
    );
    expect(await errorCode(await login({ password: 'x', username: 'inconnu' }))).toBe(
      'invalid_credentials',
    );
    const invalid = await users.request('/internal/sessions', { body: {}, method: 'POST' });
    expect(await errorCode(invalid)).toBe('invalid_input');
  });

  it('crée et liste les comptes, désactive un caissier et révoque ses sessions', async () => {
    const credentials = { password: 'caissier-password', username: 'caisse.un' };
    const input = { ...credentials, role: 'cashier' };
    const created = await users.request('/internal/users', { body: input, method: 'POST' });
    const cashier = (await created.json()) as User;
    expect(created.status).toBe(201);
    const duplicate = await users.request('/internal/users', { body: input, method: 'POST' });
    expect(await errorCode(duplicate)).toBe('user_exists');

    const page = (await (await users.request('/internal/users')).json()) as { items: User[] };
    expect(page.items.map(({ username }) => username)).toEqual([admin.username, 'caisse.un']);
    const after = await users.request('/internal/users?after=admin');
    expect(await after.json()).toMatchObject({
      items: [{ username: 'caisse.un' }],
      nextAfter: null,
    });

    const session = await token(credentials);
    expect((await verify(session)).status).toBe(200);
    const disabled = await users.request(`/internal/users/${cashier.id}`, {
      body: { active: false },
      method: 'PATCH',
    });
    expect(await disabled.json()).toMatchObject({ active: false });
    expect(await errorCode(await verify(session))).toBe('invalid_session');
    expect(await errorCode(await login(credentials))).toBe('invalid_credentials');
  });

  it('protège le compte du patron principal et signale un compte inconnu', async () => {
    const page = (await (await users.request('/internal/users')).json()) as { items: User[] };
    const owner = page.items.find(({ role }) => role === 'admin');
    expect(owner).toMatchObject({ builtIn: true, username: admin.username });

    const changes = [{ active: false }, { role: 'cashier' }, { role: 'manager' }];
    for (const body of changes) {
      const refused = await users.request(`/internal/users/${owner?.id ?? ''}`, {
        body,
        method: 'PATCH',
      });
      expect(await errorCode(refused)).toBe('built_in_account');
    }
    const removed = await users.request(`/internal/users/${owner?.id ?? ''}`, {
      method: 'DELETE',
    });
    expect(await errorCode(removed)).toBe('built_in_account');

    const found = await users.request(`/internal/users/${owner?.id ?? ''}`);
    expect(await found.json()).toMatchObject({ builtIn: true, role: 'admin' });
    const missing = await users.request('/internal/users/6e17c002-fd9d-4271-8204-a19aad5813bc');
    expect(await errorCode(missing)).toBe('user_not_found');

    const empty = await users.request(`/internal/users/${owner?.id ?? ''}`, {
      body: {},
      method: 'PATCH',
    });
    expect(await errorCode(empty)).toBe('invalid_input');

    const unknown = await users.request('/internal/users/00000000-0000-4000-8000-000000000000', {
      body: { active: true },
      method: 'PATCH',
    });
    expect(await errorCode(unknown)).toBe('user_not_found');
  });

  it('garde un administrateur actif quand aucun compte n’est marqué principal', async () => {
    // Cas d'un ADMIN_USERNAME qui ne désigne aucun administrateur actif au démarrage :
    // markBuiltIn ne marque rien et seule la garde last_admin protège le dernier administrateur.
    const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    try {
      await db.query('UPDATE accounts SET built_in = false');
      const second = await users.request('/internal/users', {
        body: { password: 'second-admin-password', role: 'admin', username: 'admin.second' },
        method: 'POST',
      });
      const { id } = (await second.json()) as User;

      const page = (await (await users.request('/internal/users')).json()) as { items: User[] };
      const others = page.items.filter(
        (account) => account.role === 'admin' && account.active && account.id !== id,
      );
      for (const other of others) {
        const disabled = await users.request(`/internal/users/${other.id}`, {
          body: { active: false },
          method: 'PATCH',
        });
        expect(disabled.status).toBe(200);
      }

      for (const body of [{ active: false }, { role: 'cashier' }]) {
        const refused = await users.request(`/internal/users/${id}`, { body, method: 'PATCH' });
        expect(refused.status).toBe(409);
        expect(await errorCode(refused)).toBe('last_admin');
      }
      const removed = await users.request(`/internal/users/${id}`, { method: 'DELETE' });
      expect(removed.status).toBe(409);
      expect(await errorCode(removed)).toBe('last_admin');

      await db.query('UPDATE accounts SET active = true WHERE id = ANY($1)', [
        others.map((other) => other.id),
      ]);
    } finally {
      await db.query('UPDATE accounts SET built_in = (username = $1)', [admin.username]);
      await db.end();
    }
  });

  it('modifie un compte et ferme ses sessions quand son identité ou ses droits changent', async () => {
    const credentials = { password: 'gerant-password', username: 'gerant.un' };
    const created = await users.request('/internal/users', {
      body: { ...credentials, role: 'cashier' },
      method: 'POST',
    });
    const account = (await created.json()) as User;
    const session = await token(credentials);

    const promoted = await users.request(`/internal/users/${account.id}`, {
      body: { role: 'admin', username: 'Gerante.Un' },
      method: 'PATCH',
    });
    expect(await promoted.json()).toMatchObject({
      builtIn: false,
      role: 'admin',
      username: 'gerante.un',
    });
    expect(await errorCode(await verify(session))).toBe('invalid_session');

    const password = 'nouveau-mot-de-passe';
    const reset = await users.request(`/internal/users/${account.id}`, {
      body: { password },
      method: 'PATCH',
    });
    expect(reset.status).toBe(200);
    expect(await errorCode(await login({ ...credentials, username: 'gerante.un' }))).toBe(
      'invalid_credentials',
    );
    expect((await login({ password, username: 'gerante.un' })).status).toBe(201);

    const taken = await users.request(`/internal/users/${account.id}`, {
      body: { username: admin.username },
      method: 'PATCH',
    });
    expect(await errorCode(taken)).toBe('user_exists');
  });

  it('supprime un compte, ferme ses sessions et libère son nom d’utilisateur', async () => {
    const credentials = { password: 'ephemere-password', username: 'caisse.ephemere' };
    const input = { ...credentials, role: 'cashier' };
    const created = await users.request('/internal/users', { body: input, method: 'POST' });
    const account = (await created.json()) as User;
    const session = await token(credentials);

    const removed = await users.request(`/internal/users/${account.id}`, { method: 'DELETE' });
    expect(removed.status).toBe(204);
    expect(await errorCode(await verify(session))).toBe('invalid_session');
    expect(await errorCode(await login(credentials))).toBe('invalid_credentials');

    const page = (await (await users.request('/internal/users')).json()) as { items: User[] };
    expect(page.items.map(({ username }) => username)).not.toContain(credentials.username);
    const again = await users.request(`/internal/users/${account.id}`, { method: 'DELETE' });
    expect(await errorCode(again)).toBe('user_not_found');

    const recreated = await users.request('/internal/users', { body: input, method: 'POST' });
    expect(recreated.status).toBe(201);
  });

  it('limite les jetons d’imprimante et d’afficheur à leurs routes, sans jamais donner d’acteur', async () => {
    const cashier = (await (await verify(await token())).json()) as Actor;
    const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    try {
      const printerToken = `ckp_${'p'.repeat(43)}`;
      const {
        rows: [printer],
      } = await db.query<{ id: string }>(
        'INSERT INTO printers (name, token_hash) VALUES ($1, $2) RETURNING id',
        ['Caisse 1', tokenHash(printerToken)],
      );
      const printed = await verify(printerToken, 'Bearer', '/api/print/events');
      expect(printed.status).toBe(200);
      expect(decoded(printed, printerHeader)).toEqual({ id: printer?.id, name: 'Caisse 1' });
      expect(printed.headers.get(actorHeader)).toBeNull();
      expect(await errorCode(await verify(printerToken))).toBe('auth_required');
      expect(
        await errorCode(await verify(`ckp_${'x'.repeat(43)}`, 'Bearer', '/api/print/events')),
      ).toBe('invalid_printer_token');

      const displayToken = `ckd_${'d'.repeat(43)}`;
      const {
        rows: [display],
      } = await db.query<{ id: string }>(
        `INSERT INTO customer_displays (cashier_id, token_hash, expires_at)
         VALUES ($1, $2, now() + interval '1 hour') RETURNING id`,
        [cashier.id, tokenHash(displayToken)],
      );
      for (const uri of ['/api/display', '/api/display/events', '/api/display?x=1']) {
        const shown = await verify(displayToken, 'Bearer', uri);
        expect(shown.status).toBe(200);
        expect(decoded(shown, displayHeader)).toEqual({ cashierId: cashier.id, id: display?.id });
        expect(shown.headers.get(actorHeader)).toBeNull();
      }
      for (const uri of ['/api/checkouts', '/api/displays', '/api/displayed', '/scale']) {
        expect(await errorCode(await verify(displayToken, 'Bearer', uri))).toBe('auth_required');
      }

      await db.query('UPDATE customer_displays SET expires_at = now() WHERE id=$1', [display?.id]);
      expect(await errorCode(await verify(displayToken, 'Bearer', '/api/display'))).toBe(
        'invalid_display_token',
      );
    } finally {
      await db.end();
    }
  });

  it('limite les tentatives de connexion par adresse IP', async () => {
    // Le quota est compté par minute : l'horloge est figée pour que les 16 essais tombent dans la
    // même fenêtre, sinon le compteur repart à zéro au changement de minute.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T10:00:30Z'));
    try {
      const wrong = { ...admin, password: 'mauvais-mot-de-passe' };
      for (let attempt = 0; attempt < 15; attempt += 1) await login(wrong, '198.51.100.9');
      expect(await errorCode(await login(admin, '198.51.100.9'))).toBe('login_rate_limited');
      expect((await login(admin, '198.51.100.10')).status).toBe(201);
    } finally {
      vi.useRealTimers();
    }
  });
});
