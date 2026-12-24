import { beforeAll, describe, expect, it } from 'vitest';
import { importMaterial } from '../src/modules/materials/service.js';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

describe('Material from tables (ADR 0347)', () => {
  it('Headings, quantities, no names skipped', () => {
    const r = importMaterial([['Kategorie', 'Artikel', 'Anzahl', 'Verleih'], ['Mobiliar', 'Stehtisch', '12', 'Party-Rent'], ['', '', '3', ''], ['Technik', 'Funkmikro', '4 Stk', 'Licht & Ton']]);
    expect(r.rows.map((x) => [x.group, x.name, x.qty, x.supplier])).toEqual([['Mobiliar', 'Stehtisch', 12, 'Party-Rent'], ['Technik', 'Funkmikro', 4, 'Licht & Ton']]);
  });
});

dbDescribe('List of materials and rental', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, pid: string, lid: string;
  let ana: { cookie: string; id: string }, ben: { cookie: string; id: string }, gast: { cookie: string; id: string };
  const as = (u: { cookie: string }) => client(app, u.cookie);
  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    ana = await inviteNewUser(app, s.cookie, s.workspaceId, 'lager@werft.test');
    ben = await inviteNewUser(app, s.cookie, s.workspaceId, 'aufbau@werft.test');
    const p = (await as(ana).post(`/api/workspaces/${s.workspaceId}/projects`, { opId: op(), name: 'Messe' })).data;
    pid = p.id;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['resources'] } });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'kunde@extern.test', access: 'view', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Kai', password: 'geheim-1234' });
    gast = { cookie: cookieFrom(acc.res), id: '' };
  });

  it('Create, change plan, count (simultaneously, never below zero), shortfall', async () => {
    const r = await as(ana).post(`/api/projects/${pid}/materials`, { opId: op(), title: 'Messestand Halle 3', outDay: '2027-03-01', backDay: '2027-03-06', rows: [{ id: 'a', name: 'Stehtisch', qty: 12, supplier: 'Party-Rent' }, { id: 'b', name: 'Barhocker', qty: 24, supplier: 'Party-Rent' }] });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    lid = r.data.id;
    const count = (u: { cookie: string }, rowId: string, field: string, extra: object) => as(u).post(`/api/projects/${pid}/materials/${lid}/count`, { opId: op(), rowId, field, ...extra });
    await Promise.all([count(ana, 'a', 'out', { delta: 6 }), count(ben, 'a', 'out', { delta: 6 })]);
    await count(ana, 'b', 'out', { value: 24 });
    await count(ana, 'a', 'back', { delta: 10 });
    await count(ben, 'a', 'broken', { delta: 1 });
    const last = await count(ana, 'b', 'back', { delta: -5 });
    expect(last.data.counts).toEqual({ a: { out: 12, back: 10, broken: 1 }, b: { out: 24, back: 0, broken: 0 } });
    expect(last.data.version).toBe(1);
    expect((await count(ana, 'x', 'out', { delta: 1 })).status).toBe(422);
    // removing a row drops its counts
    const u = await as(ana).patch(`/api/projects/${pid}/materials/${lid}`, { opId: op(), expectedVersion: 1, patch: { rows: [last.data.rows[0]] } });
    expect(Object.keys(u.data.counts)).toEqual(['a']);
  });

  it('Rights: Guest with "View" without approved assignment planning sees nothing', async () => {
    expect((await as(gast).get(`/api/projects/${pid}/materials`)).status).toBe(403);
  });

  it('Export, Import, PDF', async () => {
    const x = await app.request(`/api/projects/${pid}/materials/${lid}/export.csv`, { headers: { cookie: ana.cookie } });
    const csv = await x.text();
    expect(csv.split('\r\n')[0]!.replace(/^\ufeff/, '')).toBe('Gruppe;Artikel;Menge;Lieferant;Raus;Zurück;Defekt;Fehlt;Notiz');
    expect(csv).toContain(';Stehtisch;12;Party-Rent;12;10;1;1;');
    const im = await app.request(`/api/projects/${pid}/materials/${lid}/import?opId=${op()}&mode=append`, { method: 'POST', headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'x-werft-upload': '1', 'x-file-name': 'liste.csv' }, body: new TextEncoder().encode('Artikel;Menge\nBistrotisch;4\n') as unknown as BodyInit });
    expect(im.status).toBe(200);
    expect(((await im.json()) as { list: { rows: unknown[] } }).list.rows).toHaveLength(2);
    for (const kind of ['pack', 'return']) {
      const p = await app.request(`/api/projects/${pid}/materials/${lid}/pdf?kind=${kind}&supplier=Party-Rent`, { headers: { cookie: ana.cookie } });
      expect(p.status).toBe(200);
      expect(Buffer.from(await p.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
    }
  });
});
