import { existsSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/**
 * Paket P10 „Betrieb fürs MVP“: protokollierter Notfallzugriff der Workspace-Administration und endgültiges
 * Aufräumen gelöschter Anhänge.
 */
dbDescribe('Betrieb', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let admin: string;
  let ana: { cookie: string; id: string };
  let ben: { cookie: string; id: string };
  let pid: string;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await client(app, ana.cookie).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Geheimprojekt' })).data.id;
    await client(app, ana.cookie).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Interna' });
  });

  it('Admin sieht ohne Mitgliedschaft nur Namen und Leitung, keine Inhalte', async () => {
    const all = (await client(app, admin).get(`/api/workspaces/${ws}/all-projects`)).data.items;
    expect(all).toEqual([expect.objectContaining({ name: 'Geheimprojekt', members: 1, leads: ['ana'], joined: false })]);
    expect((await client(app, admin).get(`/api/projects/${pid}/tasks`)).status).toBe(404);
    expect((await client(app, ben.cookie).get(`/api/workspaces/${ws}/all-projects`)).status).toBe(403);
  });

  it('Notfallzugriff: nur mit Begründung, nur als Admin; protokolliert, im Verlauf, Leitung benachrichtigt', async () => {
    expect((await client(app, admin).post(`/api/projects/${pid}/emergency-access`, { opId: op(), reason: 'kurz' })).status).toBe(400);
    expect((await client(app, ben.cookie).post(`/api/projects/${pid}/emergency-access`, { opId: op(), reason: 'Ich will da rein, bitte.' })).status).toBe(403);
    const opId = op();
    const r = await client(app, admin).post(`/api/projects/${pid}/emergency-access`, { opId, reason: 'Ana ist krank, Fristen laufen ab' });
    expect(r.status).toBe(201);
    expect(r.data.role).toBe('lead');
    // Wiederholung (Antwortverlust): kein zweiter Eintrag
    expect((await client(app, admin).post(`/api/projects/${pid}/emergency-access`, { opId, reason: 'Ana ist krank, Fristen laufen ab' })).status).toBe(201);
    expect((await client(app, admin).get(`/api/projects/${pid}/tasks`)).data.items.map((t: { title: string }) => t.title)).toEqual(['Interna']);
    const log = (await client(app, admin).get(`/api/workspaces/${ws}/emergency-log`)).data.items;
    expect(log).toEqual([expect.objectContaining({ projectName: 'Geheimprojekt', userName: 'Ada Admin', reason: 'Ana ist krank, Fristen laufen ab' })]);
    const act = (await client(app, ana.cookie).get(`/api/projects/${pid}/activity`)).data.items;
    expect(act[0].meta).toMatchObject({ action: 'emergency', excerpt: 'Ana ist krank, Fristen laufen ab' });
    const inbox = (await client(app, ana.cookie).get('/api/notifications')).data.items;
    expect(inbox[0]).toMatchObject({ kind: 'emergency', title: 'Geheimprojekt' });
    expect((await client(app, admin).post(`/api/projects/${pid}/emergency-access`, { opId: op(), reason: 'Noch einmal hinein bitte' })).status).toBe(422);
  });

  it('gelöschte Anhänge werden nach der Frist endgültig entfernt – Datei und Zeile', async () => {
    const t = (await client(app, ana.cookie).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Mit Datei' })).data;
    const res = await app.request(`/api/tasks/${t.id}/attachments?opId=${op()}`, {
      method: 'POST',
      headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'content-type': 'text/plain', 'x-file-name': 'notiz.txt', 'x-werft-upload': '1' },
      body: 'Hallo',
    });
    const a = await res.json();
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq, sql } = await import('drizzle-orm');
    const { config } = await import('../src/app/config.js');
    const [row] = await db.select().from(schema.attachment).where(eq(schema.attachment.id, a.id));
    const file = path.join(config.dataDir, 'files', row!.storageKey);
    const fileExists = () => existsSync(file) || existsSync(path.join(config.dataDir, row!.storageKey));
    expect(fileExists()).toBe(true);
    await client(app, ana.cookie).del(`/api/attachments/${a.id}`, { opId: op() });
    const { purgeDeleted } = await import('../src/modules/attachments/service.js');
    expect(await purgeDeleted(30)).toBe(0); // gerade gelöscht: noch wiederherstellbar
    await db.update(schema.attachment).set({ deletedAt: sql`now() - interval '31 days'` }).where(eq(schema.attachment.id, a.id));
    expect(await purgeDeleted(30)).toBe(1);
    expect(fileExists()).toBe(false);
    expect(await db.select().from(schema.attachment).where(eq(schema.attachment.id, a.id))).toEqual([]);
  });
});
