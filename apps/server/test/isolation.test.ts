import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/**
 * Abnahmekriterium Stufe 0 (Konzept, Roadmap): Zwei Workspaces lassen sich isoliert testen.
 * Szenario aus der Leitlinie (Seite 12): „Workspace A fragt IDs von B ab → keine Inhalte, Zähler oder Ereignisse
 * aus dem fremden Bereich.“
 */
dbDescribe('Mandantentrennung', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: string;
  let wsA: string;
  let wsB: string;
  let aliceA: { cookie: string; id: string };
  let bobB: { cookie: string; id: string };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app, 'admin@werft.test', 'Workspace A');
    admin = s.cookie;
    wsA = s.workspaceId;
    const created = await client(app, admin).post('/api/workspaces', { opId: op(), name: 'Workspace B' });
    expect(created.status).toBe(201);
    wsB = created.data.workspace.id;
    aliceA = await inviteNewUser(app, admin, wsA, 'alice@a.test');
    bobB = await inviteNewUser(app, admin, wsB, 'bob@b.test');
  });

  it('listet nur eigene Workspaces', async () => {
    const a = await client(app, aliceA.cookie).get('/api/me');
    expect(a.data.workspaces.map((w: { id: string }) => w.id)).toEqual([wsA]);
    const b = await client(app, bobB.cookie).get('/api/workspaces');
    expect(b.data.items.map((w: { id: string }) => w.id)).toEqual([wsB]);
  });

  it('antwortet für fremde Workspaces mit 404 – auf jedem Weg', async () => {
    const c = client(app, aliceA.cookie);
    for (const r of [
      await c.get(`/api/workspaces/${wsB}`),
      await c.get(`/api/workspaces/${wsB}/members`),
      await c.get(`/api/workspaces/${wsB}/invitations`),
      await c.patch(`/api/workspaces/${wsB}`, { opId: op(), expectedVersion: 1, patch: { name: 'gekapert' } }),
      await c.post(`/api/workspaces/${wsB}/invitations`, { opId: op(), email: 'x@x.test' }),
      await c.patch(`/api/workspaces/${wsB}/members/${bobB.id}`, { opId: op(), expectedVersion: 1, patch: { suspended: true } }),
      await c.del(`/api/workspaces/${wsB}/members/${bobB.id}`, { opId: op() }),
    ]) {
      expect(r.status).toBe(404);
      expect(JSON.stringify(r.data)).not.toContain('Workspace B');
      expect(JSON.stringify(r.data)).not.toContain('bob@');
    }
    // Und der fremde Workspace ist unverändert
    const b = await client(app, bobB.cookie).get(`/api/workspaces/${wsB}`);
    expect(b.data.name).toBe('Workspace B');
  });

  it('ein nicht existierender und ein fremder Workspace sind nicht unterscheidbar', async () => {
    const c = client(app, aliceA.cookie);
    const foreign = await c.get(`/api/workspaces/${wsB}/members`);
    const missing = await c.get('/api/workspaces/00000000-0000-4000-8000-000000000000/members');
    expect(foreign.status).toBe(missing.status);
    expect(foreign.data).toEqual(missing.data);
  });

  it('Instanz-Admins sehen Workspaces in der Verwaltung, aber keine Inhalte ohne Mitgliedschaft', async () => {
    const list = await client(app, admin).get('/api/admin/workspaces');
    expect(list.status).toBe(200);
    expect(list.data.items.map((w: { name: string }) => w.name).sort()).toEqual(['Workspace A', 'Workspace B']);
    // Workspace B hat die Admin-Person selbst angelegt und ist dort Admin; A ebenso. Ein dritter, für jemand anderen
    const other = await client(app, admin).post('/api/workspaces', { opId: op(), name: 'Workspace C', adminEmail: 'carla@c.test' });
    expect(other.status).toBe(201);
    expect(other.data.acceptUrl).toMatch(/\/einladung\//);
    const wsC = other.data.workspace.id;
    expect((await client(app, admin).get(`/api/workspaces/${wsC}/members`)).status).toBe(404);
  });

  it('nur Instanz-Admins legen Workspaces an', async () => {
    const r = await client(app, aliceA.cookie).post('/api/workspaces', { opId: op(), name: 'Eigenbau' });
    expect(r.status).toBe(403);
  });

  it('Einladungen eines Workspaces sind für andere Workspaces nicht widerrufbar', async () => {
    const inv = await client(app, admin).post(`/api/workspaces/${wsB}/invitations`, { opId: op(), email: 'neu@b.test' });
    const invId = inv.data.invitation.id;
    // Alice ist Admin in A? Nein – Mitglied. Darum ein zweiter Admin in A:
    const adminA2 = await inviteNewUser(app, admin, wsA, 'admin2@a.test', 'admin');
    const r = await client(app, adminA2.cookie).del(`/api/workspaces/${wsA}/invitations/${invId}`, { opId: op() });
    expect(r.status).toBe(404);
    const still = await client(app, admin).get(`/api/workspaces/${wsB}/invitations`);
    expect(still.data.items.map((i: { id: string }) => i.id)).toContain(invId);
  });

  it('Ereignisse landen nur im Strom des eigenen Workspaces', async () => {
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const rows = await db.select().from(schema.event).where(eq(schema.event.scopeId, wsA));
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.workspaceId).toBe(wsA);
      expect(JSON.stringify(r.payload ?? null)).not.toContain('bob@b.test');
    }
  });
});
