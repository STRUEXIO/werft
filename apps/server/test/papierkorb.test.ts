import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * ADR 0125 (Nachprüfung 0.111 U03 Stufe 3): Papierkorb für Projekte – nur die Leitung, für alle anderen unsichtbar,
 * archiviert zugleich, Vorschau der Folgen, Export, Wiederherstellen (früherer Archivstand bleibt) und gesondertes
 * endgültiges Löschen (Namen eintippen; Speicher, Ereignisse, Linkgäste weg). Aufbewahrung über den stündlichen Lauf.
 */
dbDescribe('Projekt-Papierkorb', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let pid: string;
  let taskId: string;
  const as = (u: User) => client(app, u.cookie);
  const cards = async (u: User, archived = false) => ((await as(u).get(`/api/workspaces/${ws}/projects${archived ? '?archived=1' : ''}`)).data.items as { id: string }[]).map((x) => x.id);
  const version = async () => (await as(ana).get(`/api/projects/${pid}`)).data.version as number;
  const upload = (name: string, body: string) =>
    Promise.resolve(
      app.request(`/api/projects/${pid}/files?opId=${op()}`, {
        method: 'POST',
        headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'content-type': 'text/plain', 'x-file-name': encodeURIComponent(name), 'x-werft-upload': '1' },
        body,
      }),
    ).then(async (r) => ({ status: r.status, data: await r.json() }));

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommerfest 2025' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: await version(), patch: { tools: ['files'] } });
    taskId = (await as(ben).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Zelt bestellen' })).data.id;
    await as(ben).post(`/api/tasks/${taskId}/comments`, { opId: op(), body: 'Angebot liegt vor' });
    expect((await upload('Plan.txt', 'Lageplan')).status).toBe(201);
  });

  it('In den Papierkorb: nur Leitung; danach für alle anderen unsichtbar, auch nicht im Archiv', async () => {
    expect((await as(ben).post(`/api/projects/${pid}/trash`, { opId: op(), expectedVersion: await version() })).status).toBe(403);
    const r = await as(ana).post(`/api/projects/${pid}/trash`, { opId: op(), expectedVersion: await version() });
    expect(r.status).toBe(200);
    expect(r.data.purgeOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((await as(ben).get(`/api/projects/${pid}`)).status).toBe(404);
    expect((await as(ben).get(`/api/tasks/${taskId}`)).status).toBe(404);
    expect((await as(ana).get(`/api/projects/${pid}/tasks`)).status).toBe(404);
    expect((await as(ana).get(`/api/projects/${pid}`)).data).toMatchObject({ archived: true });
    for (const u of [ana, ben]) {
      expect(await cards(u)).not.toContain(pid);
      expect(await cards(u, true)).not.toContain(pid);
    }
    expect((await as(ben).get(`/api/search?workspace=${ws}&q=Sommerfest`)).data.projects ?? []).toEqual([]);
    const t = (await as(ana).get(`/api/workspaces/${ws}/trash`)).data;
    expect(t.retentionDays).toBe(30);
    expect(t.items).toEqual([expect.objectContaining({ id: pid, name: 'Sommerfest 2025', trashedBy: expect.any(String) })]);
    expect((await as(ben).get(`/api/workspaces/${ws}/trash`)).data.items).toEqual([]);
    // Schreiben geht nicht, auch nicht für die Leitung
    expect((await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'x' })).status).toBe(404);
  });

  it('Vorschau der Folgen und Export – nur Leitung', async () => {
    const p = (await as(ana).get(`/api/projects/${pid}/delete-preview`)).data;
    expect(p).toMatchObject({ name: 'Sommerfest 2025', trashed: true, content: { tasks: 1, files: 1, bytes: 8 }, people: { members: 2, guests: 0, linkGuests: 0 } });
    expect((await as(ben).get(`/api/projects/${pid}/delete-preview`)).status).toBe(404);
    const e = await app.request(`/api/projects/${pid}/export.json`, { headers: { cookie: ana.cookie } });
    expect(e.headers.get('content-disposition')).toMatch(/attachment/);
    const json = await e.json();
    expect(json.format).toBe('werft-project-export');
    expect(json.tasks[0]).toMatchObject({ title: 'Zelt bestellen' });
    expect(json.comments[0]).toMatchObject({ body: 'Angebot liegt vor', author: expect.any(String) });
    expect(json.files[0]).toMatchObject({ name: 'Plan.txt', versions: 1 });
  });

  it('Wiederherstellen: wieder da und schreibbar; war es vorher archiviert, bleibt es archiviert', async () => {
    expect((await as(ana).post(`/api/projects/${pid}/untrash`, { opId: op() })).data).toEqual({ restored: true, archived: false });
    expect(await cards(ben)).toContain(pid);
    expect((await as(ben).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Strom' })).status).toBe(201);
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: await version(), patch: { archived: true } });
    await as(ana).post(`/api/projects/${pid}/trash`, { opId: op(), expectedVersion: await version() });
    expect((await as(ana).post(`/api/projects/${pid}/untrash`, { opId: op() })).data).toEqual({ restored: true, archived: true });
    expect(await cards(ben, true)).toContain(pid);
  });

  it('Endgültig löschen: nur aus dem Papierkorb, mit Namen; Inhalte, Ereignisse und Speicher weg', async () => {
    const { db } = await import('../src/platform/db/index.js');
    const { sql } = await import('drizzle-orm');
    expect((await as(ana).post(`/api/workspaces/${ws}/trash/${pid}/purge`, { opId: op(), confirmName: 'Sommerfest 2025' })).status).toBe(422);
    await as(ana).post(`/api/projects/${pid}/trash`, { opId: op(), expectedVersion: await version() });
    expect((await as(ana).post(`/api/workspaces/${ws}/trash/${pid}/purge`, { opId: op(), confirmName: 'Sommerfest' })).status).toBe(400);
    expect((await as(ben).post(`/api/workspaces/${ws}/trash/${pid}/purge`, { opId: op(), confirmName: 'Sommerfest 2025' })).status).toBe(404);
    const keys = ((await db.execute(sql`select storage_key as k from file_version where project_id = ${pid}`)) as unknown as { k: string }[]).map((x) => x.k);
    expect(keys).toHaveLength(1);
    const opId = op();
    const r = await as(ana).post(`/api/workspaces/${ws}/trash/${pid}/purge`, { opId, confirmName: 'Sommerfest 2025' });
    expect(r.data).toEqual({ purged: true, name: 'Sommerfest 2025' });
    expect((await as(ana).post(`/api/workspaces/${ws}/trash/${pid}/purge`, { opId, confirmName: 'Sommerfest 2025' })).data).toEqual(r.data);
    expect((await as(ana).get(`/api/projects/${pid}`)).status).toBe(404);
    const left = (await db.execute(sql`select (select count(*)::int from task where project_id = ${pid}) as t, (select count(*)::int from event where scope_type = 'project' and scope_id = ${pid}) as e`)) as unknown as { t: number; e: number }[];
    expect(left[0]).toEqual({ t: 0, e: 0 });
    const files = await import('../src/platform/files.js');
    await expect(files.open(keys[0]!)).rejects.toThrow();
  });

  it('Aufbewahrung: der stündliche Lauf löscht nach Ablauf', async () => {
    const { purgeExpiredProjects } = await import('../src/modules/projects/trash.js');
    const p2 = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Alt' })).data;
    await as(ana).post(`/api/projects/${p2.id}/trash`, { opId: op(), expectedVersion: p2.version });
    expect(await purgeExpiredProjects(30)).toBe(0);
    expect(await purgeExpiredProjects(0)).toBe(1);
    expect((await as(ana).get(`/api/workspaces/${ws}/trash`)).data.items).toEqual([]);
  });
});
