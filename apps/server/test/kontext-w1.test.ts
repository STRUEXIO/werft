import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Item = { kind: string; title: string; relation: string | null; fixed?: boolean; day?: string | null };

/**
 * ADR 0167 (Briefing „Zusammenhänge“ W1): Kontext am Inhalt – Abhängigkeiten und Fristbindung erscheinen in derselben
 * Verweisliste wie Herkunft und Material, nur gelesen (nicht lösbar), nur Sichtbares; eine reine Verknüpfung ändert
 * weder Frist noch Status.
 */
dbDescribe('W1: Kontext am Inhalt', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User;
  let ben: User;
  let pid: string;
  const T: Record<string, { id: string; version: number; dueDate: string | null; completedAt: string | null }> = {};
  let ev: string;
  const as = (u: User) => client(app, u.cookie);
  const items = async (u: User, kind: string, id: string) => (await as(u).get(`/api/projects/${pid}/links?kind=${kind}&id=${id}`)).data.items as Item[];
  const brief = (xs: Item[]) => xs.map((x) => `${x.kind}:${x.title}:${x.relation ?? '-'}`).sort();

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Fachtag' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['events', 'docs'] } });
    // Team-Bereich ohne Ben mit einer vertraulichen Vorarbeit
    const area = randomUUID();
    await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), id: area, name: 'Leitung' });
    const a = (await as(ana).get(`/api/projects/${pid}/areas`)).data.items[0];
    await as(ana).patch(`/api/areas/${area}`, { opId: op(), expectedVersion: a.version, patch: { visibility: 'team' } });
    const secretList = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), id: randomUUID(), name: 'Vertraulich', areaId: area })).data.id;
    for (const n of ['Programm', 'Raum buchen', 'Einladung']) T[n] = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: n, dueDate: '2027-03-01' })).data;
    T['Honorar klären'] = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Honorar klären', listId: secretList })).data;
    // Programm wartet auf Raum buchen und Honorar klären; Einladung wartet auf Programm
    await as(ana).patch(`/api/tasks/${T['Programm']!.id}/dependencies`, { opId: op(), add: [T['Raum buchen']!.id, T['Honorar klären']!.id], remove: [] });
    await as(ana).patch(`/api/tasks/${T['Einladung']!.id}/dependencies`, { opId: op(), add: [T['Programm']!.id], remove: [] });
    ev = (await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: randomUUID(), title: 'Fachtag', when: { allDay: true, startDay: '2027-03-15' } })).data.id;
    const prog = (await as(ana).get(`/api/tasks/${T['Programm']!.id}`)).data;
    expect((await as(ana).put(`/api/tasks/${prog.id}/binding`, { opId: op(), expectedVersion: prog.version, eventId: ev, offset: -14 })).status).toBe(200);
  });

  it('Aufgabe: wartet auf / wird gebraucht für / Frist hängt an – nicht lösbar, mit Tag des Termins', async () => {
    const xs = await items(ana, 'task', T['Programm']!.id);
    expect(brief(xs)).toEqual(['event:Fachtag:boundTo', 'task:Einladung:neededBy', 'task:Honorar klären:needs', 'task:Raum buchen:needs']);
    expect(xs.every((x) => x.fixed)).toBe(true);
    expect(xs.find((x) => x.kind === 'event')?.day).toBe('2027-03-15');
  });

  it('Termin: gebundene Fristen; verborgene Vorarbeit weder als Titel noch als Zeile', async () => {
    expect(brief(await items(ana, 'event', ev))).toEqual(['task:Programm:bound']);
    const benSees = await items(ben, 'task', T['Programm']!.id);
    expect(brief(benSees)).toEqual(['event:Fachtag:boundTo', 'task:Einladung:neededBy', 'task:Raum buchen:needs']);
    expect(JSON.stringify(benSees)).not.toContain('Honorar');
  });

  it('reine Verknüpfung ändert weder Frist noch Status; Lösen löscht nichts', async () => {
    const before = (await as(ana).get(`/api/tasks/${T['Raum buchen']!.id}`)).data;
    const link = (on: boolean) => as(ana).put(`/api/projects/${pid}/links`, { opId: op(), from: { kind: 'task', id: before.id }, to: { kind: 'event', id: ev }, on });
    expect((await link(true)).status).toBe(200);
    const linked = (await as(ana).get(`/api/tasks/${before.id}`)).data;
    expect([linked.dueDate, linked.completedAt, linked.statusId, linked.version]).toEqual([before.dueDate, before.completedAt, before.statusId, before.version]);
    expect(brief(await items(ana, 'task', before.id))).toContain('event:Fachtag:-');
    expect((await link(false)).status).toBe(200);
    expect((await as(ana).get(`/api/tasks/${before.id}`)).status).toBe(200);
    expect((await as(ana).get(`/api/events/${ev}`)).status).toBe(200);
  });

  it('erledigte Vorarbeit zeigt ihren Zustand', async () => {
    const r = (await as(ana).get(`/api/tasks/${T['Raum buchen']!.id}`)).data;
    await as(ana).patch(`/api/tasks/${r.id}`, { opId: op(), expectedVersion: r.version, patch: { completed: true } });
    const x = (await items(ana, 'task', T['Programm']!.id)).find((y) => y.title === 'Raum buchen') as Item & { done: boolean };
    expect(x.done).toBe(true);
  });
});
