import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/**
 * Paket P1 (Briefing, Seite 6): „Nur Name bzw. Titel sind Pflicht; Workspace- und Projektgrenzen sind geprüft.“
 */
dbDescribe('Projekte und Aufgaben – Modell und Grenzen', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: string;
  let ws: string;
  let ana: { cookie: string; id: string };
  let ben: { cookie: string; id: string };
  let projA: string;
  let projB: string;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
  });

  it('Ablauf A: Projekt nur mit Namen – unsichtbare erste Liste und drei Status entstehen mit', async () => {
    const r = await client(app, ana.cookie).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Infoabend' });
    expect(r.status).toBe(201);
    expect(r.data).toMatchObject({ name: 'Infoabend', role: 'lead', archived: false, version: 1 });
    projA = r.data.id;
    const snap = await client(app, ana.cookie).get(`/api/projects/${projA}/snapshot`);
    expect(snap.data.lists).toHaveLength(1);
    expect(snap.data.lists[0].name).toBeNull();
    expect(snap.data.statuses.map((s: { category: string }) => s.category)).toEqual(['open', 'active', 'done']);
    expect(snap.data.members).toEqual([expect.objectContaining({ userId: ana.id, role: 'lead' })]);
    expect(snap.data.cursor).toBeGreaterThan(0);
    const b = await client(app, ben.cookie).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Bens Projekt' });
    projB = b.data.id;
  });

  it('Regel R1: eine Aufgabe braucht nur einen Titel; leerer Titel ist ungültig', async () => {
    const ok = await client(app, ana.cookie).post(`/api/projects/${projA}/tasks`, { opId: op(), title: 'Raum buchen' });
    expect(ok.status).toBe(201);
    expect(ok.data).toMatchObject({ title: 'Raum buchen', completedAt: null, dueDate: null, assigneeIds: [], parentId: null, version: 1 });
    const empty = await client(app, ana.cookie).post(`/api/projects/${projA}/tasks`, { opId: op(), title: '   ' });
    expect(empty.status).toBe(400);
    expect(empty.data.fieldErrors.title).toBeTruthy();
  });

  it('Reihenfolge: anhängen, nach einer Aufgabe einfügen, Mehrzeilen-Einfügen in Reihenfolge', async () => {
    const c = client(app, ana.cookie);
    const b = await c.post(`/api/projects/${projA}/tasks`, { opId: op(), title: 'Presse einladen' });
    const page0 = await c.get(`/api/projects/${projA}/tasks`);
    const first = page0.data.items[0];
    const mid = await c.post(`/api/projects/${projA}/tasks`, { opId: op(), title: 'Dazwischen', afterId: first.id });
    const bulk = await c.post(`/api/projects/${projA}/tasks/bulk`, { opId: op(), titles: ['Flyer', 'Catering', 'Nachbereitung'] });
    expect(bulk.status).toBe(201);
    const page = await c.get(`/api/projects/${projA}/tasks`);
    expect(page.data.items.map((t: { title: string }) => t.title)).toEqual(['Raum buchen', 'Dazwischen', 'Presse einladen', 'Flyer', 'Catering', 'Nachbereitung']);
    expect(mid.data.id).not.toBe(b.data.id);
  });

  it('Abhaken setzt den Zeitpunkt ohne Spaltenwechsel; Statuswechsel nach Erledigt schließt ab', async () => {
    const c = client(app, ana.cookie);
    const t = (await c.get(`/api/projects/${projA}/tasks`)).data.items[0];
    const snap = await c.get(`/api/projects/${projA}/snapshot`);
    const done = snap.data.statuses.find((s: { category: string }) => s.category === 'done');
    const r1 = await c.patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { completed: true } });
    expect(r1.data.statusId).toBe(t.statusId);
    expect(r1.data.completedAt).toBeTruthy();
    expect((await c.get(`/api/projects/${projA}/tasks?state=done`)).data.items.map((x: { id: string }) => x.id)).toContain(t.id);
    const r2 = await c.patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: r1.data.version, patch: { completed: false } });
    expect(r2.data.completedAt).toBeNull();
    // Status direkt setzen (z. B. aus dem Board) hält completedAt konsistent
    const r3 = await c.patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: r2.data.version, patch: { statusId: done.id } });
    expect(r3.data.completedAt).toBeTruthy();
  });

  it('Regel R4: Termin direkt setzen; unplausible Daten und Start nach Fälligkeit werden abgelehnt', async () => {
    const c = client(app, ana.cookie);
    const t = (await c.get(`/api/projects/${projA}/tasks`)).data.items[0];
    const ok = await c.patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { dueDate: '2026-11-20' } });
    expect(ok.data.dueDate).toBe('2026-11-20');
    expect((await c.patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: ok.data.version, patch: { dueDate: '0202-11-20' } })).status).toBe(400);
    const late = await c.patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: ok.data.version, patch: { startDate: '2026-12-01' } });
    expect(late.status).toBe(422);
  });

  it('Versionskonflikt: veraltete Änderung wird mit aktuellem Stand abgelehnt', async () => {
    const c = client(app, ana.cookie);
    const t = (await c.get(`/api/projects/${projA}/tasks`)).data.items[1];
    await c.patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { title: 'Neu A' } });
    const stale = await c.patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { title: 'Neu B' } });
    expect(stale.status).toBe(409);
    expect(stale.data.current.title).toBe('Neu A');
  });

  it('Projektgrenzen: Nicht-Mitglieder und Workspace-Admins ohne Beitritt bekommen 404 – auf jedem Weg', async () => {
    const t = (await client(app, ana.cookie).get(`/api/projects/${projA}/tasks`)).data.items[0];
    for (const cookie of [ben.cookie, admin]) {
      const c = client(app, cookie);
      for (const r of [
        await c.get(`/api/projects/${projA}`),
        await c.get(`/api/projects/${projA}/snapshot`),
        await c.get(`/api/projects/${projA}/tasks`),
        await c.post(`/api/projects/${projA}/tasks`, { opId: op(), title: 'Eindringling' }),
        await c.get(`/api/tasks/${t.id}`),
        await c.patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { title: 'gekapert' } }),
        await c.del(`/api/tasks/${t.id}`, { opId: op() }),
      ]) {
        expect(r.status).toBe(404);
        expect(JSON.stringify(r.data)).not.toContain('Infoabend');
      }
    }
    const lobby = await client(app, ben.cookie).get(`/api/workspaces/${ws}/projects`);
    expect(lobby.data.items.map((p: { id: string }) => p.id)).toEqual([projB]);
  });

  it('fremde IDs innerhalb erlaubter Projekte: Listen, Status, Nachbarn und Zuständige anderer Projekte greifen nicht', async () => {
    // Ana tritt Bens Projekt bei – sie darf beide Projekte, aber nichts mischen
    const add = await client(app, ben.cookie).post(`/api/projects/${projB}/members`, { opId: op(), userId: ana.id });
    expect(add.status).toBe(201);
    const c = client(app, ana.cookie);
    const snapA = (await c.get(`/api/projects/${projA}/snapshot`)).data;
    const snapB = (await c.get(`/api/projects/${projB}/snapshot`)).data;
    const tA = (await c.get(`/api/projects/${projA}/tasks`)).data.items[0];
    const tB = (await c.post(`/api/projects/${projB}/tasks`, { opId: op(), title: 'In B' })).data;

    expect((await c.post(`/api/projects/${projA}/tasks`, { opId: op(), title: 'x', listId: snapB.lists[0].id })).status).toBe(404);
    expect((await c.post(`/api/projects/${projA}/tasks`, { opId: op(), title: 'x', afterId: tB.id })).status).toBe(422);
    expect((await c.patch(`/api/tasks/${tA.id}`, { opId: op(), expectedVersion: tA.version, patch: { statusId: snapB.statuses[0].id } })).status).toBe(422);
    expect((await c.post(`/api/tasks/${tA.id}/move`, { opId: op(), expectedVersion: tA.version, listId: snapB.lists[0].id })).status).toBe(404);
    expect((await c.post(`/api/tasks/${tA.id}/move`, { opId: op(), expectedVersion: tA.version, listId: snapA.lists[0].id, afterId: tB.id })).status).toBe(422);
    // Ben ist nicht in Projekt A: nicht zuständig machbar
    expect((await c.patch(`/api/tasks/${tA.id}/assignees`, { opId: op(), add: [ben.id] })).status).toBe(422);
    expect((await c.post(`/api/projects/${projA}/tasks`, { opId: op(), title: 'x', assigneeIds: [ben.id] })).status).toBe(422);
  });

  it('die Datenbank selbst verhindert Aufgaben mit Liste oder Status eines anderen Projekts', async () => {
    const { sql } = await import('../src/platform/db/index.js');
    const [a] = await sql`select id, workspace_id from project where id = ${projA}`;
    const [listB] = await sql`select id from task_list where project_id = ${projB}`;
    const [statusA] = await sql`select id from task_status where project_id = ${projA}`;
    await expect(
      sql`insert into task (workspace_id, project_id, list_id, title, status_id, position) values (${a!.workspace_id}, ${projA}, ${listB!.id}, 'x', ${statusA!.id}, 'a0')`,
    ).rejects.toThrow(/foreign key/);
    const other = await client(app, admin).post('/api/workspaces', { opId: op(), name: 'Anderer WS' });
    await expect(sql`insert into task_list (workspace_id, project_id, position) values (${other.data.workspace.id}, ${projA}, 'a0')`).rejects.toThrow(/foreign key/);
  });

  it('Verschieben: zweite Liste, Aufgabe wandert, ID und Version bleiben nachvollziehbar', async () => {
    const c = client(app, ana.cookie);
    const list2 = await c.post(`/api/projects/${projA}/lists`, { opId: op(), name: 'Nachbereitung' });
    expect(list2.status).toBe(201);
    const items = (await c.get(`/api/projects/${projA}/tasks`)).data.items;
    const t = items.at(-1);
    const moved = await c.post(`/api/tasks/${t.id}/move`, { opId: op(), expectedVersion: t.version, listId: list2.data.id });
    expect(moved.status).toBe(200);
    expect(moved.data).toMatchObject({ id: t.id, listId: list2.data.id, version: t.version + 1 });
    const inNew = await c.get(`/api/projects/${projA}/tasks?list=${list2.data.id}`);
    expect(inNew.data.items.map((x: { id: string }) => x.id)).toEqual([t.id]);
    // Zurück an den Anfang der ersten Liste, vor die bisher erste Aufgabe
    const firstList = (await c.get(`/api/projects/${projA}/snapshot`)).data.lists[0].id;
    const head = (await c.get(`/api/projects/${projA}/tasks?list=${firstList}`)).data.items[0];
    const back = await c.post(`/api/tasks/${t.id}/move`, { opId: op(), expectedVersion: moved.data.version, listId: firstList, beforeId: head.id });
    expect(back.status).toBe(200);
    expect((await c.get(`/api/projects/${projA}/tasks?list=${firstList}`)).data.items[0].id).toBe(t.id);
  });

  it('Zuständige als Delta; wer das Projekt verlässt, ist bei offenen Aufgaben nicht mehr zuständig', async () => {
    const c = client(app, ben.cookie);
    const t = (await c.post(`/api/projects/${projB}/tasks`, { opId: op(), title: 'Gemeinsam', assigneeIds: [ana.id, ben.id] })).data;
    expect(t.assigneeIds.sort()).toEqual([ana.id, ben.id].sort());
    const r = await c.patch(`/api/tasks/${t.id}/assignees`, { opId: op(), add: [], remove: [ben.id] });
    expect(r.data.assigneeIds).toEqual([ana.id]);
    const leave = await client(app, ana.cookie).del(`/api/projects/${projB}/members/${ana.id}`, { opId: op() });
    expect(leave.status).toBe(200);
    expect((await c.get(`/api/tasks/${t.id}`)).data.assigneeIds).toEqual([]);
    expect((await client(app, ana.cookie).get(`/api/projects/${projB}`)).status).toBe(404);
  });

  it('die letzte Projektleitung bleibt; nur Workspace-Mitglieder kommen ins Projekt', async () => {
    const c = client(app, ana.cookie);
    expect((await c.del(`/api/projects/${projA}/members/${ana.id}`, { opId: op() })).status).toBe(422);
    expect((await c.post(`/api/projects/${projA}/members`, { opId: op(), userId: 'unbekannt' })).status).toBe(422);
    const other = await client(app, admin).post('/api/workspaces', { opId: op(), name: 'Dritter WS' });
    const outsider = await inviteNewUser(app, admin, other.data.workspace.id, 'fremd@werft.test');
    expect((await c.post(`/api/projects/${projA}/members`, { opId: op(), userId: outsider.id })).status).toBe(422);
    expect((await client(app, outsider.cookie).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'x' })).status).toBe(404);
  });

  it('seitenweise laden: stabile Reihenfolge ohne Lücken und Doppelte', async () => {
    const c = client(app, ana.cookie);
    const p = (await c.post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Groß' })).data.id;
    for (let i = 0; i < 3; i++) await c.post(`/api/projects/${p}/tasks/bulk`, { opId: op(), titles: Array.from({ length: 100 }, (_, j) => `Aufgabe ${i * 100 + j + 1}`) });
    const seen: string[] = [];
    let after: string | null = null;
    do {
      const page: { data: { items: { title: string }[]; next: string | null } } = await c.get(`/api/projects/${p}/tasks?limit=120${after ? `&after=${after}` : ''}`);
      seen.push(...page.data.items.map((t) => t.title));
      after = page.data.next;
    } while (after);
    expect(seen).toHaveLength(300);
    expect(seen[0]).toBe('Aufgabe 1');
    expect(seen.at(-1)).toBe('Aufgabe 300');
    expect(new Set(seen).size).toBe(300);
    const cards = await c.get(`/api/workspaces/${ws}/projects`);
    expect(cards.data.items.find((x: { id: string }) => x.id === p)).toMatchObject({ openTasks: 300, doneTasks: 0 });
  });

  it('Archivieren: Aufgabe verschwindet aus Listen, ihre ID ist danach nicht mehr erreichbar', async () => {
    const c = client(app, ana.cookie);
    const t = (await c.post(`/api/projects/${projA}/tasks`, { opId: op(), title: 'Wegräumen' })).data;
    expect((await c.del(`/api/tasks/${t.id}`, { opId: op() })).status).toBe(200);
    expect((await c.get(`/api/tasks/${t.id}`)).status).toBe(404);
    expect((await c.get(`/api/projects/${projA}/tasks`)).data.items.map((x: { id: string }) => x.id)).not.toContain(t.id);
  });

  it('Rückgängig: archivierte Aufgabe kommt an ihre Stelle zurück; Fremde können nichts wiederherstellen', async () => {
    const c = client(app, ana.cookie);
    const p = (await c.post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Undo' })).data.id;
    await c.post(`/api/projects/${p}/tasks/bulk`, { opId: op(), titles: ['eins', 'zwei', 'drei'] });
    const items = (await c.get(`/api/projects/${p}/tasks`)).data.items;
    await c.del(`/api/tasks/${items[1].id}`, { opId: op() });
    expect((await client(app, ben.cookie).post(`/api/tasks/${items[1].id}/restore`, { opId: op() })).status).toBe(404);
    const r = await c.post(`/api/tasks/${items[1].id}/restore`, { opId: op() });
    expect(r.status).toBe(200);
    expect((await c.get(`/api/projects/${p}/tasks`)).data.items.map((x: { title: string }) => x.title)).toEqual(['eins', 'zwei', 'drei']);
  });

  it('Projekt umbenennen und archivieren nur durch die Leitung; Lobby trennt Archiv', async () => {
    const lead = client(app, ana.cookie);
    const p = (await lead.post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Alt' })).data;
    await lead.post(`/api/projects/${p.id}/members`, { opId: op(), userId: ben.id });
    expect((await client(app, ben.cookie).patch(`/api/projects/${p.id}`, { opId: op(), expectedVersion: p.version, patch: { name: 'x' } })).status).toBe(403);
    const r = await lead.patch(`/api/projects/${p.id}`, { opId: op(), expectedVersion: p.version, patch: { archived: true } });
    expect(r.data.archived).toBe(true);
    expect((await lead.get(`/api/workspaces/${ws}/projects`)).data.items.map((x: { id: string }) => x.id)).not.toContain(p.id);
    expect((await lead.get(`/api/workspaces/${ws}/projects?archived=1`)).data.items.map((x: { id: string }) => x.id)).toContain(p.id);
  });
});
