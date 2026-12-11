/**
 * Test de concurrence sur la stack Docker lancée (`docker compose up -d --wait`).
 *
 * 1. Charge : bien plus de ventes que de stock, lancées en même temps à travers la passerelle et
 *    les réplicas de l'API ; chaque encaissement est envoyé deux fois (double clic).
 * 2. KO : une réplique de l'API est arrêtée en pleine charge, puis relancée ; chaque caisse dont
 *    l'encaissement a échoué le renvoie à l'identique, comme le ferait un caissier.
 *
 * Après chaque phase, la base PostgreSQL est relue : stock jamais négatif, stock final égal au
 * stock de départ moins les articles payés, une seule sortie de stock et un seul paiement par vente.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';

import { sale, session, stock } from '../packages/contracts/dist/index.js';

const run = promisify(execFile);
const base =
  process.env.CHECKOFF_BASE_URL || `https://localhost:${process.env.CHECKOFF_HTTPS_PORT || '8443'}`;
const secret = process.env.ADMIN_PASSWORD;
assert.ok(secret, 'Définir ADMIN_PASSWORD pour le test de concurrence.');
const instances = new Set<string>();
const unitPriceCents = 250;
const payment = { method: 'card', tenderedCents: unitPriceCents };

interface Outcome {
  code?: string;
  status: number;
}

async function call(path: string, token: string, method = 'GET', body?: unknown) {
  const headers = new Headers({ authorization: `Bearer ${token}` });
  if (body !== undefined) headers.set('content-type', 'application/json');
  const response = await fetch(base + path, {
    body: body === undefined ? undefined : JSON.stringify(body),
    headers,
    method,
    signal: AbortSignal.timeout(20_000),
  });
  const instance = response.headers.get('x-checkoff-instance');
  if (instance) instances.add(instance);
  return response;
}

async function data(path: string, token: string, method = 'GET', body?: unknown, status = 200) {
  const response = await call(path, token, method, body);
  const value: unknown = await response.json();
  assert.equal(response.status, status, `${method} ${path} ${JSON.stringify(value)}`);
  return value;
}

/** Encaissement : statut HTTP, ou 0 si la connexion a été coupée (réplique arrêtée). */
async function finalize(path: string, token: string): Promise<Outcome> {
  try {
    const response = await call(path + '/finalize', token, 'POST', payment);
    const body = (await response.json().catch(() => ({}))) as { error?: { code?: string } };
    return { code: body.error?.code, status: response.status };
  } catch {
    return { status: 0 };
  }
}

/** Requête SQL lue par psql dans le conteneur postgres : une ligne par résultat. */
async function sql(query: string): Promise<string[]> {
  const { stdout } = await run('docker', [
    'compose',
    'exec',
    '-T',
    'postgres',
    'psql',
    '-U',
    'checkoff',
    '-d',
    'checkoff',
    '-At',
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    query,
  ]);
  return stdout.trim().split('\n').filter(Boolean);
}

async function onHand(gencod: string, token: string): Promise<number> {
  return stock.parse(await data('/api/stock/' + gencod, token)).onHand;
}

/** Article neuf, vendu à l'unité, avec `quantity` en stock. */
async function stocked(token: string, quantity: number): Promise<string> {
  const gencod = String(randomInt(1_000_000, 10_000_000)).padStart(13, '0');
  await data(
    '/api/articles',
    token,
    'POST',
    {
      brand: 'Checkoff',
      category: 'Concurrence',
      gencod,
      name: 'Article disputé ' + randomUUID().slice(0, 4),
      unitPriceCents,
      vatRateBps: 2000,
    },
    201,
  );
  await data('/api/stock/' + gencod, token, 'PUT', { expectedOnHand: 0, onHand: quantity });
  return gencod;
}

/** Ouvre `count` ventes d'un article chacune, en parallèle. */
async function baskets(token: string, gencod: string, count: number): Promise<string[]> {
  return Promise.all(
    Array.from({ length: count }, async () => {
      const opened = sale.parse(await data('/api/checkouts', token, 'POST', undefined, 201));
      const path = '/api/checkouts/' + opened.id;
      await data(path + '/lines/' + gencod, token, 'PUT', { quantity: 1 });
      return path;
    }),
  );
}

/** Relit la base et vérifie que ventes, paiements et stock racontent la même histoire. */
async function consistent(gencod: string, initial: number, paths: string[]): Promise<number> {
  const ids = paths.map((path) => path.split('/').pop() ?? '');
  const list = ids.map((id) => `'${id}'`).join(',');
  const [summary] = await sql(
    `SELECT
       (SELECT on_hand FROM inventory WHERE gencod='${gencod}'),
       (SELECT count(*) FROM sales WHERE id IN (${list}) AND paid_at IS NOT NULL),
       (SELECT coalesce(sum(l.quantity),0) FROM sale_lines l JOIN sales s ON s.id=l.sale_id
          WHERE s.id IN (${list}) AND s.paid_at IS NOT NULL AND l.gencod='${gencod}'),
       (SELECT count(*) FROM stock_movements WHERE sale_id IN (${list})),
       (SELECT count(*) FROM sales WHERE id IN (${list}) AND paid_at IS NOT NULL AND payment IS NULL)`,
  );
  const [remaining, paid, sold, movements, unpaid] = (summary ?? '').split('|').map(Number);
  assert.ok(remaining !== undefined && remaining >= 0, 'Le stock ne devient jamais négatif.');
  assert.equal(sold, initial - remaining, 'Stock final = stock de départ − articles payés.');
  assert.equal(movements, paid, 'Une seule sortie de stock par vente payée.');
  assert.equal(unpaid, 0, 'Toute vente payée porte son paiement.');
  return paid ?? 0;
}

async function waitHealthy(container: string): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const { stdout } = await run('docker', [
      'inspect',
      '-f',
      '{{.State.Health.Status}}',
      container,
    ]);
    if (stdout.trim() === 'healthy') return;
    await wait(1000);
  }
  assert.fail(`${container} ne redevient pas sain.`);
}

/** Attend que la passerelle répartisse sur au moins deux réplicas (une réplique relancée y revient). */
async function bothReplicas(): Promise<void> {
  const seen = new Set<string>();
  for (let attempt = 0; attempt < 60 && seen.size < 2; attempt += 1) {
    const response = await fetch(base + '/health', { signal: AbortSignal.timeout(5000) });
    const { instance } = (await response.json()) as { instance?: string };
    if (response.ok && instance) seen.add(instance);
    if (seen.size < 2) await wait(500);
  }
  assert.ok(seen.size >= 2, 'La passerelle sert au moins deux réplicas API.');
}

await bothReplicas();
const token = session.parse(
  await data(
    '/api/auth/login',
    '',
    'POST',
    { password: secret, username: process.env.ADMIN_USERNAME || 'admin' },
    201,
  ),
).token;

// 1. Charge : 60 caisses pour 20 articles, chaque encaissement envoyé deux fois en même temps.
const loadStock = 20;
const loadArticle = await stocked(token, loadStock);
const loadSales = await baskets(token, loadArticle, 60);
const started = Date.now();
const outcomes = await Promise.all(
  loadSales.map(async (path) => Promise.all([finalize(path, token), finalize(path, token)])),
);
const elapsed = Date.now() - started;
const statuses = outcomes.flat().map(({ code, status }) => code ?? String(status));
assert.ok(
  statuses.every((status) => ['200', 'insufficient_stock'].includes(status)),
  `Réponses inattendues : ${[...new Set(statuses)].join(', ')}`,
);
const paidOnce = outcomes.filter((pair) => pair.some(({ status }) => status === 200)).length;
assert.equal(paidOnce, loadStock, 'Exactement autant de ventes payées que d’articles en stock.');
assert.equal(await consistent(loadArticle, loadStock, loadSales), loadStock);
assert.equal(await onHand(loadArticle, token), 0);
assert.ok(instances.size >= 2, 'La charge est répartie sur plusieurs réplicas API.');
console.log(
  `Charge : ${loadSales.length * 2} encaissements simultanés en ${elapsed} ms sur ${instances.size} réplicas, ${loadStock} ventes payées, ${loadSales.length - loadStock} refusées faute de stock, aucun double paiement.`,
);

// 2. KO : une réplique de l'API tombe pendant 40 encaissements, puis revient.
const { stdout: replicas } = await run('docker', ['compose', 'ps', '-q', 'api']);
const [victim] = replicas.trim().split('\n');
assert.ok(victim && replicas.trim().split('\n').length >= 2, 'Au moins deux réplicas API.');
const koStock = 30;
const koArticle = await stocked(token, koStock);
const koSales = await baskets(token, koArticle, 40);
const crash = (async () => {
  await wait(30);
  await run('docker', ['kill', victim]);
})();
const firstTry = await Promise.all(
  koSales.map(async (path, index) => {
    await wait(index * 5);
    return finalize(path, token);
  }),
);
await crash;
const failed = firstTry.filter(({ status }) => status !== 200 && status !== 409).length;

// Le caissier dont l'encaissement a échoué le renvoie à l'identique : rejoué, jamais doublé.
const retried = await Promise.all(
  koSales.map(async (path, index) => {
    if (firstTry[index]?.status === 200) return firstTry[index];
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const outcome = await finalize(path, token);
      if (outcome.status === 200 || outcome.status === 409) return outcome;
      await wait(500);
    }
    return finalize(path, token);
  }),
);
assert.ok(
  retried.every(({ status }) => status === 200 || status === 409),
  'Après la panne, chaque encaissement aboutit ou est refusé proprement.',
);
const koPaid = await consistent(koArticle, koStock, koSales);
assert.equal(koPaid, retried.filter(({ status }) => status === 200).length);
assert.equal(koPaid, koStock, 'Les 30 articles sont vendus une seule fois chacun.');
await run('docker', ['start', victim]);
await waitHealthy(victim);
console.log(
  `KO : réplique API arrêtée pendant 40 encaissements (${failed} interrompus au premier essai), tous rejoués sans double paiement ni stock incohérent ; réplique relancée et saine.`,
);
