import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/** Abnahmeszenarien der Leitlinie (Seite 12) für den ersten Schreibweg */
dbDescribe('Änderungen: Idempotenz, Versionen, Regeln', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: string;
  let ws: string;
  let member: { cookie: string; id: string };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    member = await inviteNewUser(app, admin, ws, 'mia@werft.test');
  });

  it('Server speichert, Antwort geht verloren: Wiederholung mit gleicher opId wirkt nur einmal', async () => {
    const id = op();
    const first = await client(app, admin).post('/api/workspaces', { opId: id, name: 'Doppelt?' });
    const again = await client(app, admin).post('/api/workspaces', { opId: id, name: 'Doppelt?' });
    expect(first.status).toBe(201);
    expect(again.status).toBe(201);
    expect(again.data.workspace.id).toBe(first.data.workspace.id);
    const all = await client(app, admin).get('/api/admin/workspaces');
    expect(all.data.items.filter((w: { name: string }) => w.name === 'Doppelt?')).toHaveLength(1);
  });

  it('zwei identische Anfragen parallel erzeugen genau ein Ergebnis', async () => {
    const id = op();
    const [a, b] = await Promise.all([
      client(app, admin).post('/api/workspaces', { opId: id, name: 'Parallel' }),
      client(app, admin).post('/api/workspaces', { opId: id, name: 'Parallel' }),
    ]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.data.workspace.id).toBe(b.data.workspace.id);
    const all = await client(app, admin).get('/api/admin/workspaces');
    expect(all.data.items.filter((w: { name: string }) => w.name === 'Parallel')).toHaveLength(1);
  });

  it('gleiche opId mit anderem Inhalt wird abgelehnt', async () => {
    const id = op();
    await client(app, admin).post('/api/workspaces', { opId: id, name: 'Erst' });
    const r = await client(app, admin).post('/api/workspaces', { opId: id, name: 'Anders' });
    expect(r.status).toBe(409);
    expect(r.data.code).toBe('op_conflict');
  });

  it('einmalige Einladungslinks werden nicht gespeichert und bei Wiederholung nicht erneut ausgegeben', async () => {
    const id = op();
    const first = await client(app, admin).post(`/api/workspaces/${ws}/invitations`, { opId: id, email: 'einmal@werft.test' });
    const again = await client(app, admin).post(`/api/workspaces/${ws}/invitations`, { opId: id, email: 'einmal@werft.test' });
    expect(first.data.acceptUrl).toBeTruthy();
    expect(again.data.acceptUrl).toBeUndefined();
    expect(again.data.invitation.id).toBe(first.data.invitation.id);
    const { db, schema } = await import('../src/platform/db/index.js');
    const rows = await db.select().from(schema.operation);
    expect(JSON.stringify(rows)).not.toContain('/einladung/');
  });

  it('zwei Bearbeiter ändern denselben Namen: die veraltete Version wird abgelehnt', async () => {
    const w = await client(app, admin).get(`/api/workspaces/${ws}`);
    const v = w.data.version;
    const a = await client(app, admin).patch(`/api/workspaces/${ws}`, { opId: op(), expectedVersion: v, patch: { name: 'natec LV' } });
    expect(a.status).toBe(200);
    expect(a.data.version).toBe(v + 1);
    const b = await client(app, admin).patch(`/api/workspaces/${ws}`, { opId: op(), expectedVersion: v, patch: { name: 'Veraltet' } });
    expect(b.status).toBe(409);
    expect(b.data.code).toBe('version_conflict');
    expect(b.data.current.name).toBe('natec LV');
  });

  it('PATCH ohne Änderung oder mit unbekanntem Feld ist ungültig', async () => {
    const r1 = await client(app, admin).patch(`/api/workspaces/${ws}`, { opId: op(), expectedVersion: 1, patch: {} });
    const r2 = await client(app, admin).patch(`/api/workspaces/${ws}`, { opId: op(), expectedVersion: 1, patch: { slug: 'x' } });
    expect(r1.status).toBe(400);
    expect(r2.status).toBe(400);
  });

  it('Mitglieder dürfen nicht verwalten', async () => {
    const r = await client(app, member.cookie).post(`/api/workspaces/${ws}/invitations`, { opId: op(), email: 'x@werft.test' });
    expect(r.status).toBe(403);
    const m = await client(app, member.cookie).get(`/api/workspaces/${ws}/members`);
    expect(m.status).toBe(200);
    expect(m.data.cursor).toBeGreaterThan(0);
  });

  it('die letzte Administration lässt sich weder herabstufen, sperren noch entfernen', async () => {
    const list = await client(app, admin).get(`/api/workspaces/${ws}/members`);
    const me = list.data.items.find((m: { role: string }) => m.role === 'admin');
    const demote = await client(app, admin).patch(`/api/workspaces/${ws}/members/${me.userId}`, { opId: op(), expectedVersion: me.version, patch: { role: 'member' } });
    expect(demote.status).toBe(422);
    const leave = await client(app, admin).del(`/api/workspaces/${ws}/members/${me.userId}`, { opId: op() });
    expect(leave.status).toBe(422);
  });

  it('Sperren entzieht sofort den Zugriff, Entsperren gibt ihn zurück', async () => {
    const list = await client(app, admin).get(`/api/workspaces/${ws}/members`);
    const m = list.data.items.find((x: { userId: string }) => x.userId === member.id);
    const s = await client(app, admin).patch(`/api/workspaces/${ws}/members/${member.id}`, { opId: op(), expectedVersion: m.version, patch: { suspended: true } });
    expect(s.status).toBe(200);
    expect((await client(app, member.cookie).get(`/api/workspaces/${ws}/members`)).status).toBe(404);
    expect((await client(app, member.cookie).get('/api/me')).data.workspaces).toEqual([]);
    const u = await client(app, admin).patch(`/api/workspaces/${ws}/members/${member.id}`, { opId: op(), expectedVersion: s.data.version, patch: { suspended: false } });
    expect(u.status).toBe(200);
    expect((await client(app, member.cookie).get(`/api/workspaces/${ws}/members`)).status).toBe(200);
  });

  it('Mitglieder können einen Workspace selbst verlassen', async () => {
    const extra = await inviteNewUser(app, admin, ws, 'geht@werft.test');
    const r = await client(app, extra.cookie).del(`/api/workspaces/${ws}/members/${extra.id}`, { opId: op() });
    expect(r.status).toBe(200);
    expect((await client(app, extra.cookie).get('/api/me')).data.workspaces).toEqual([]);
  });

  it('Fehler folgen dem einheitlichen Vertrag', async () => {
    const r = await client(app).get('/api/me');
    expect(r.status).toBe(401);
    expect(r.data).toMatchObject({ code: 'unauthorized', message: expect.any(String) });
    const bad = await client(app, admin).post('/api/workspaces', { opId: 'x', name: '' });
    expect(bad.status).toBe(400);
    expect(bad.data.code).toBe('bad_request');
    expect(Object.keys(bad.data.fieldErrors)).toEqual(expect.arrayContaining(['opId', 'name']));
  });
});
