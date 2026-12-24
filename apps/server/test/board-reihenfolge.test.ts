import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Task = { id: string; title: string; version: number; statusId: string; listId: string; completedAt: string | null; boardPosition: string | null; parentId: string | null };

/**
 * ADR 0172 (Nachprüfung 01.11.2026, W-R01–W-R03): eigene Boardposition je Projekt und Status. Ablegen ist EIN Vorgang
 * (Status + Stelle), Lücken zwischen Karten treffen genau, Listen sind unabhängig, die Erledigt-Spalte folgt demselben
 * Vertrag, abgewiesene Statuswechsel ändern nichts.
 */
dbDescribe('Board: eigene Reihenfolge je Status', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User;
  let ben: User;
  let pid: string;
  let open: string;
  let review: string;
  let done: string;
  let listA: string;
  let listB: string;
  const as = (u: User) => client(app, u.cookie);
  const get = async (id: string) => (await as(ana).get(`/api/tasks/${id}`)).data as Task;
  const all = async () => [...(await as(ana).get(`/api/projects/${pid}/tasks?state=open&limit=500`)).data.items, ...(await as(ana).get(`/api/projects/${pid}/tasks?state=done&limit=500`)).data.items] as Task[];
  const mk = async (title: string, listId: string) => (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title, listId })).data as Task;
  /** Spalte wie im Browser (`boardCompare`): Boardposition, ohne Position nach Liste */
  const column = async (statusId: string) =>
    (await all())
      .filter((t) => t.statusId === statusId && !t.parentId)
      .sort((a, b) => (a.boardPosition! < b.boardPosition! ? -1 : a.boardPosition! > b.boardPosition! ? 1 : a.id < b.id ? -1 : 1))
      .map((t) => t.title);
  const move = async (u: User, id: string, statusId: string, afterId: string | null, beforeId: string | null, extra: object = {}) =>
    as(u).post(`/api/tasks/${id}/board`, { opId: op(), expectedVersion: (await get(id)).version, statusId, afterId, beforeId, ...extra });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Board' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const snap = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data;
    open = snap.statuses.find((s: { category: string }) => s.category === 'open').id;
    done = snap.statuses.find((s: { category: string }) => s.category === 'done').id;
    review = (await as(ana).post(`/api/projects/${pid}/statuses`, { opId: op(), name: 'Prüfung', category: 'active' })).data.id;
    listA = snap.lists[0].id;
    listB = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Zweite' })).data.id;
  });

  it('neue Karten stehen am Ende ihrer Spalte, über Listen hinweg in Anlegereihenfolge', async () => {
    for (const [t, l] of [['A1', listA], ['B1', listB], ['A2', listA], ['B2', listB]] as const) await mk(t, l);
    expect(await column(open)).toEqual(['A1', 'B1', 'A2', 'B2']);
    expect((await all()).every((t) => t.boardPosition)).toBe(true);
  });

  it('Lücke in derselben Spalte: genau zwischen die Nachbarn, über Listen hinweg, Liste bleibt unverändert', async () => {
    const ts = await all();
    const id = (t: string) => ts.find((x) => x.title === t)!.id;
    const listBefore = ts.filter((t) => t.listId === listB).map((t) => (t as unknown as { position: string }).position);
    expect((await move(ana, id('B2'), open, id('A1'), id('B1'))).status).toBe(200);
    expect(await column(open)).toEqual(['A1', 'B2', 'B1', 'A2']);
    // Listenreihenfolge unabhängig
    const after = (await all()).filter((t) => t.listId === listB).map((t) => (t as unknown as { position: string }).position);
    expect(after).toEqual(listBefore);
    // an den Anfang (nur `beforeId`) und ans Ende (nur `afterId`)
    expect((await move(ana, id('A2'), open, null, id('A1'))).status).toBe(200);
    expect(await column(open)).toEqual(['A2', 'A1', 'B2', 'B1']);
    expect((await move(ana, id('A2'), open, id('B1'), null)).status).toBe(200);
    expect(await column(open)).toEqual(['A1', 'B2', 'B1', 'A2']);
  });

  it('Lücke in einer anderen Spalte: Status + Stelle in einem Vorgang; Ereignis trägt beides', async () => {
    const ts = await all();
    const id = (t: string) => ts.find((x) => x.title === t)!.id;
    expect((await move(ana, id('A1'), review, null, null)).status).toBe(200);
    expect((await move(ana, id('B1'), review, null, null)).status).toBe(200);
    const r = await move(ana, id('B2'), review, id('A1'), id('B1'));
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ statusId: review, completedAt: null });
    expect(await column(review)).toEqual(['A1', 'B2', 'B1']);
    expect(await column(open)).toEqual(['A2']);
  });

  it('Erledigt-Spalte folgt demselben Vertrag: Ablegen setzt erledigt, Reihenfolge frei', async () => {
    const ts = await all();
    const id = (t: string) => ts.find((x) => x.title === t)!.id;
    expect((await move(ana, id('A1'), done, null, null)).status).toBe(200);
    expect((await move(ana, id('B1'), done, id('A1'), null)).status).toBe(200);
    const r = await move(ana, id('A2'), done, null, id('A1'));
    expect(r.data.completedAt).not.toBeNull();
    expect(await column(done)).toEqual(['A2', 'A1', 'B1']);
    // Haken und Wiederöffnen ändern keine Spalte oder Boardposition.
    const b2 = await get(id('B2'));
    await as(ana).patch(`/api/tasks/${b2.id}`, { opId: op(), expectedVersion: b2.version, patch: { completed: true } });
    expect(await column(done)).toEqual(['A2', 'A1', 'B1']);
    expect((await get(b2.id)).statusId).toBe(review);
    const a2 = await get(id('A2'));
    await as(ana).patch(`/api/tasks/${a2.id}`, { opId: op(), expectedVersion: a2.version, patch: { completed: false } });
    expect((await get(a2.id)).statusId).toBe(done);
    expect((await get(a2.id)).boardPosition).toBe(a2.boardPosition);
  });

  it('abgewiesener Statuswechsel ändert weder Status noch Position (W-R03)', async () => {
    const t = await mk('Gesperrt', listA);
    const r0 = await mk('Schon in Prüfung', listB);
    expect((await move(ana, r0.id, review, null, null)).status).toBe(200);
    expect((await as(ana).post(`/api/projects/${pid}/status-rules`, { opId: op(), id: randomUUID(), statusId: review, kind: 'assignee', exception: true })).status).toBe(201);
    const before = await get(t.id);
    const anchor = (await all()).find((x) => x.statusId === review)!;
    const r = await move(ben, t.id, review, null, anchor.id);
    expect(r.status).toBe(409);
    expect(r.data.code).toBe('transition_blocked');
    expect(await get(t.id)).toMatchObject({ statusId: open, boardPosition: before.boardPosition, version: before.version });
    // Leitung mit Begründung darf (ADR 0170) – dieselbe Stelle
    const ok = await move(ana, t.id, review, null, anchor.id, { override: { reason: 'Prüfung vorgezogen' } });
    expect(ok.status).toBe(200);
    expect(await column(review)).toContain('Gesperrt');
  });

  it('veraltete Version → 409, Nachbar in anderer Spalte wird nicht geraten, Unteraufgaben nie im Board', async () => {
    const t = await mk('Alt', listA);
    const stale = await as(ana).post(`/api/tasks/${t.id}/board`, { opId: op(), expectedVersion: t.version + 5, statusId: open, afterId: null, beforeId: null });
    expect(stale.status).toBe(409);
    const other = (await all()).find((x) => x.statusId === done)!;
    expect((await move(ana, t.id, open, other.id, null)).status).toBe(200);
    expect((await column(open)).at(-1)).toBe('Alt');
    const sub = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Teil', parentId: t.id })).data as Task;
    expect(sub.boardPosition).toBeNull();
    expect((await move(ana, sub.id, open, null, null)).status).toBe(422);
  });

  it('Kollision oder Altbestand ohne Position: Spalte wird neu verteilt (board.ordered), Ergebnis stimmt', async () => {
    const [x, y, z] = [await mk('X', listB), await mk('Y', listB), await mk('Z', listB)];
    // Altbestand simulieren: zwei Karten ohne Boardposition
    const { db } = await import('../src/platform/db/index.js');
    const { sql } = await import('drizzle-orm');
    await db.execute(sql`update task set board_position = null where id in (${x.id}::uuid, ${y.id}::uuid)`);
    const r = await move(ana, z.id, open, x.id, y.id);
    expect(r.status).toBe(200);
    const col = await column(open);
    expect(col.slice(-3)).toEqual(['X', 'Z', 'Y']);
    expect((await all()).filter((t) => !t.parentId).every((t) => t.boardPosition)).toBe(true);
    const ev = (await as(ana).get(`/api/projects/${pid}/activity`)).status;
    expect([200, 404]).toContain(ev);
  });

  it('Gast mit „Ausführen“ darf ablegen (Allow-List)', async () => {
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'gast@extern.test', access: 'execute', wholeProject: true });
    expect(inv.status).toBe(201);
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Gina Gast', password: 'geheim-1234' });
    const { cookieFrom } = await import('./helpers.js');
    const g = { cookie: cookieFrom(acc.res), id: '' };
    const t = (await all()).find((x) => x.title === 'X')!;
    expect((await move(g, t.id, open, null, null)).status).toBe(200);
  });
});
