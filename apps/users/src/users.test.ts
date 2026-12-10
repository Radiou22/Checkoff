import 'reflect-metadata';
import { Redis } from 'ioredis';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Actor, User } from '@checkoff/contracts';
import { actorHeader } from '@checkoff/contracts';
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

/** Vérification demandée par la passerelle (forward_auth), avec l'en-tête Authorization reçu. */
function verify(value: string, scheme = 'Bearer') {
  return users.request('/internal/forward-auth', {
    headers: { authorization: `${scheme} ${value}` },
  });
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

  it('garde au moins un administrateur actif et signale un compte inconnu', async () => {
    const page = (await (await users.request('/internal/users')).json()) as { items: User[] };
    const owner = page.items.find(({ role }) => role === 'admin');
    const last = await users.request(`/internal/users/${owner?.id ?? ''}`, {
      body: { active: false },
      method: 'PATCH',
    });
    expect(await errorCode(last)).toBe('last_admin');
    const unknown = await users.request('/internal/users/00000000-0000-4000-8000-000000000000', {
      body: { active: true },
      method: 'PATCH',
    });
    expect(await errorCode(unknown)).toBe('user_not_found');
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
