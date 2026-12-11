import { afterAll, beforeAll, expect, it } from 'vitest';

import type { PrinterCreated, PrintJob, Sale } from '@checkoff/contracts';
import { Database } from '@checkoff/infra';

import type { TestApi } from './testing.js';
import { errorCode, startApi } from './testing.js';

/** Flux de l'agent d'impression : identifiants des travaux annoncés par `event: job`. */
interface AgentStream {
  next: () => Promise<null | string>;
  stop: () => Promise<void>;
}

let api: TestApi;
let admin: string;
let cashier: string;

beforeAll(async () => {
  api = await startApi('printing', 12);
  admin = await api.login();
  const login = { password: 'caissier-password', username: 'caisse.impression' };
  await api.request('/api/users', { body: login, method: 'POST', token: admin });
  cashier = await api.login(login.username, login.password);
});

afterAll(async () => {
  await api.close();
});

async function follow(token: string): Promise<AgentStream> {
  const response = await api.request('/api/print/events', { token });
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  if (!response.body) throw new Error('Flux SSE sans corps.');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  return {
    next: async () => {
      for (;;) {
        const end = buffer.indexOf('\n\n');
        if (end === -1) {
          const { done, value } = await reader.read();
          if (done) return null;
          buffer += value;
          continue;
        }
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const data = /^event: job\ndata: (.+)$/mu.exec(block)?.[1];
        if (data) return (JSON.parse(data) as { id: string }).id;
      }
    },
    stop: () => reader.cancel(),
  };
}

async function paidSale(): Promise<Sale> {
  const opened = await api.request('/api/checkouts', { method: 'POST', token: cashier });
  const sale = (await opened.json()) as Sale;
  await api.request(`/api/checkouts/${sale.id}/lines/3760123456789`, {
    body: { quantity: 1 },
    method: 'PUT',
    token: cashier,
  });
  const paid = await api.request(`/api/checkouts/${sale.id}/finalize`, {
    body: { method: 'card', tenderedCents: 240 },
    method: 'POST',
    token: cashier,
  });
  expect(paid.ok).toBe(true);
  return sale;
}

async function createPrinter(name: string): Promise<PrinterCreated> {
  const response = await api.request('/api/printers', {
    body: { name },
    method: 'POST',
    token: admin,
  });
  expect(response.status).toBe(201);
  return (await response.json()) as PrinterCreated;
}

const print = (saleId: string, printerId: string) =>
  api.request(`/api/checkouts/${saleId}/print`, {
    body: { printerId },
    method: 'POST',
    token: cashier,
  });

it('déclare une imprimante dont le jeton n’ouvre que les routes de l’agent', async () => {
  const { printer, token } = await createPrinter('Caisse jeton');
  expect(token).toMatch(/^ckp_/u);
  expect(printer).toMatchObject({ lastSeenAt: null, name: 'Caisse jeton', online: false });
  expect(await errorCode(await api.request('/api/printers', { token }))).toBe('auth_required');
  expect(await errorCode(await api.request('/api/print/events', { token: cashier }))).toBe(
    'printer_required',
  );
  // Le caissier voit les imprimantes, seul un gestionnaire en déclare.
  const listed = await api.request('/api/printers', { token: cashier });
  expect(((await listed.json()) as { name: string }[]).map(({ name }) => name)).toContain(
    'Caisse jeton',
  );
  const refused = await api.request('/api/printers', {
    body: { name: 'Pirate' },
    method: 'POST',
    token: cashier,
  });
  expect(refused.status).toBe(403);
  const taken = await api.request('/api/printers', {
    body: { name: 'caisse JETON' },
    method: 'POST',
    token: admin,
  });
  expect(await errorCode(taken)).toBe('printer_name_taken');
});

it('imprime l’original puis des duplicatas, et rattrape les travaux à la reconnexion', async () => {
  const { printer, token } = await createPrinter('Caisse 1');
  const sale = await paidSale();

  // Agent hors ligne : le travail attend dans la file durable.
  const first = await print(sale.id, printer.id);
  expect(first.status).toBe(201);
  const job = (await first.json()) as PrintJob;
  expect(job).toMatchObject({ kind: 'ticket', saleId: sale.id, state: 'pending' });
  // Double clic : le travail en attente est renvoyé, pas un second ticket.
  expect(((await (await print(sale.id, printer.id)).json()) as PrintJob).id).toBe(job.id);

  const agent = await follow(token);
  expect(await agent.next()).toBe(job.id);
  const content = await api.request(`/api/print/jobs/${job.id}/content`, { token });
  expect(content.headers.get('content-type')).toBe('application/octet-stream');
  expect([...new Uint8Array(await content.arrayBuffer())].slice(0, 2)).toEqual([0x1b, 0x40]);
  expect(api.pdf.payloads.at(-1)).toMatchObject({
    duplicate: false,
    receipt: { sale: { id: sale.id }, type: 'ticket' },
  });
  const done = await api.request(`/api/print/jobs/${job.id}/result`, {
    body: { state: 'printed' },
    method: 'POST',
    token,
  });
  expect(await done.json()).toMatchObject({ state: 'printed' });
  // Résultat rejoué : rien ne change, et le ticket ne se retélécharge plus.
  const replay = await api.request(`/api/print/jobs/${job.id}/result`, {
    body: { error: 'Plus de papier', state: 'failed' },
    method: 'POST',
    token,
  });
  expect(await replay.json()).toMatchObject({ error: null, state: 'printed' });
  const finished = await api.request(`/api/print/jobs/${job.id}/content`, { token });
  expect(await errorCode(finished)).toBe('print_job_finished');

  // L'agent connecté reçoit la réimpression aussitôt : c'est un duplicata.
  const again = (await (await print(sale.id, printer.id)).json()) as PrintJob;
  expect(again.kind).toBe('duplicate');
  expect(await agent.next()).toBe(again.id);
  await api.request(`/api/print/jobs/${again.id}/content`, { token });
  expect(api.pdf.payloads.at(-1)).toMatchObject({ duplicate: true });
  const failed = await api.request(`/api/print/jobs/${again.id}/result`, {
    body: { error: 'Plus de papier', state: 'failed' },
    method: 'POST',
    token,
  });
  expect(await failed.json()).toMatchObject({ error: 'Plus de papier', state: 'failed' });
  await agent.stop();

  const listed = await api.request('/api/printers', { token: admin });
  expect(await listed.json()).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: printer.id, online: true })]),
  );
});

it('marque DUPLICATA un ticket déjà téléchargé et abandonne les tickets trop anciens', async () => {
  const { printer, token } = await createPrinter('Caisse 2');
  const sale = await paidSale();
  const job = (await (await print(sale.id, printer.id)).json()) as PrintJob;

  // Agent tombé après le téléchargement : le travail « sent » revient à la reconnexion.
  await api.request(`/api/print/jobs/${job.id}/content`, { token });
  const agent = await follow(token);
  expect(await agent.next()).toBe(job.id);
  await api.request(`/api/print/jobs/${job.id}/content`, { token });
  expect(api.pdf.payloads.at(-1)).toMatchObject({ duplicate: true });
  await agent.stop();

  // Client parti : un ticket vieux de plus de dix minutes ne sort plus.
  const db = new Database();
  try {
    await db.pool.query(
      'UPDATE print_jobs SET created_at = now() - interval \'11 minutes\' WHERE id = $1',
      [job.id],
    );
  } finally {
    await db.onApplicationShutdown();
  }
  const expired = await api.request(`/api/print/jobs/${job.id}/content`, { token });
  expect(await errorCode(expired)).toBe('print_job_finished');
});

it('refuse une vente non réglée, une imprimante inconnue et un jeton révoqué', async () => {
  const { printer, token } = await createPrinter('Caisse 3');
  const opened = await api.request('/api/checkouts', { method: 'POST', token: cashier });
  const open = (await opened.json()) as Sale;
  expect(await errorCode(await print(open.id, printer.id))).toBe('checkout_unpaid');
  const sale = await paidSale();
  expect(await errorCode(await print(sale.id, '00000000-0000-4000-8000-000000000000'))).toBe(
    'printer_not_found',
  );

  // Révocation : le flux ouvert se ferme et le jeton ne vaut plus rien.
  const agent = await follow(token);
  const revoked = await api.request(`/api/printers/${printer.id}`, {
    method: 'DELETE',
    token: admin,
  });
  expect(revoked.status).toBe(204);
  expect(await agent.next()).toBeNull();
  expect(await errorCode(await api.request('/api/print/events', { token }))).toBe(
    'invalid_printer_token',
  );
  expect(await errorCode(await print(sale.id, printer.id))).toBe('printer_not_found');
});
