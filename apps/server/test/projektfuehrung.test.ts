import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type T = { id: string; title: string; version: number };

/**
 * Audit 0.36 Etappe B „Projektführung“: F07 „Braucht Aufmerksamkeit“ (blockiert, dringend ohne Zuständige,
 * ausstehende Entscheidungen), F08 nächster Meilenstein unabhängig vom 14-Tage-Fenster, F09 Entscheidungen mit
 * festem Bezug, Folgeaufgabe und unveränderter Vorgeschichte.
 */
dbDescribe('Projektführung', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let pid: string;
  const T: Record<string, T> = {};
  const as = (u: User) => client(app, u.cookie);
  const today = new Date().toISOString().slice(0, 10);
  const add = (n: number) => {
    const x = new Date(`${today}T12:00:00Z`);
    x.setUTCDate(x.getUTCDate() + n);
    return x.toISOString().slice(0, 10);
  };
  const overview = async (u = ana, area?: string) => (await as(u).get(`/api/projects/${pid}/overview?today=${today}${area ? `&area=${area}` : ''}`)).data;
  const patch = async (name: string, p: object) => {
    const r = await as(ana).patch(`/api/tasks/${T[name]!.id}`, { opId: op(), expectedVersion: T[name]!.version, patch: p });
    expect(r.status).toBe(200);
    T[name] = r.data;
  };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Relaunch' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['overview', 'docs', 'talk'] } });
    for (const title of ['Briefing', 'Entwurf', 'Texte', 'Abnahme', 'Launch', 'Domain', 'Fotos']) T[title] = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title })).data;
  });

  it('F08: nächster Meilenstein auch in vier Wochen; Erledigte verdrängen ihn nicht; mehrere am selben Tag', async () => {
    expect((await overview()).milestones).toEqual([]);
    await patch('Abnahme', { milestone: true, dueDate: add(10) });
    await patch('Launch', { milestone: true, dueDate: add(24) });
    let o = await overview();
    expect(o.upcoming.map((x: T) => x.title)).toEqual(['Abnahme']);
    expect(o.milestones.map((x: T) => x.title)).toEqual(['Abnahme']);
    await patch('Abnahme', { completed: true });
    o = await overview();
    expect(o.upcoming).toEqual([]); // außerhalb von 14 Tagen …
    expect(o.milestones.map((x: T) => x.title)).toEqual(['Launch']); // … und trotzdem sichtbar
    await patch('Domain', { milestone: true, dueDate: add(24) });
    expect((await overview()).milestones.map((x: T) => x.title).sort()).toEqual(['Domain', 'Launch']);
  });

  it('F07: blockiert und dringend ohne Zuständige – mit Zahl, Beispielen und Tabellenfilter', async () => {
    const raw = await overview();
    let a = raw.attention;
    expect(a).toMatchObject({ blocked: 0, unassigned: 0, decisions: 0 });
    await as(ana).patch(`/api/tasks/${T['Texte']!.id}/dependencies`, { opId: op(), add: [T['Entwurf']!.id], remove: [] });
    await patch('Fotos', { priority: 1 });
    await patch('Briefing', { dueDate: add(-1) });
    await patch('Entwurf', { dueDate: add(2) });
    await as(ana).patch(`/api/tasks/${T['Entwurf']!.id}/assignees`, { opId: op(), add: [ben.id] }); // zuständig: kein Handlungsbedarf
    T['Entwurf'] = (await as(ana).get(`/api/tasks/${T['Entwurf']!.id}`)).data;
    a = (await overview()).attention;
    expect(a.blocked).toBe(1);
    expect(a.blockedTasks.map((x: T) => x.title)).toEqual(['Texte']);
    expect(a.unassigned).toBe(2);
    expect(a.unassignedTasks.map((x: T) => x.title)).toEqual(['Briefing', 'Fotos']);
    const table = async (q: string) => ((await as(ana).get(`/api/projects/${pid}/table?today=${today}&${q}`)).data.items as T[]).map((x) => x.title).sort();
    expect(await table('blocked=1')).toEqual(['Texte']);
    expect(await table('urgent=1&assignee=none')).toEqual(['Briefing', 'Fotos']);
    // Vorgänger erledigt → nicht mehr blockiert
    await patch('Entwurf', { completed: true });
    expect((await overview()).attention.blocked).toBe(0);
  });

  it('F09: Entscheidung mit Bezug, Folgeaufgabe, Rückweg – spätere löst ab, ohne zu überschreiben', async () => {
    const topic = randomUUID();
    await as(ana).post(`/api/projects/${pid}/topics`, { opId: op(), id: topic, title: 'Farbwelt Startseite', body: 'Hell oder dunkel?', decisionNeeded: true });
    let o = await overview();
    expect(o.attention.decisions).toBe(1);
    expect(o.attention.decisionTopics).toEqual([{ id: topic, title: 'Farbwelt Startseite' }]);
    const page = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Briefing Gestaltung' })).data;
    const first = randomUUID();
    const r = await as(ben).post(`/api/topics/${topic}/decisions`, { opId: op(), id: first, text: 'Hell, mit Akzent Mennige.', ref: { kind: 'page', id: page.id }, followUp: { title: 'Farben im Entwurf umsetzen' } });
    expect(r.status).toBe(201);
    expect(r.data).toMatchObject({ text: 'Hell, mit Akzent Mennige.', decidedBy: ben.id, ref: { kind: 'page', id: page.id, title: 'Briefing Gestaltung' }, superseded: false });
    expect(r.data.taskId).toBeTruthy();
    o = await overview();
    expect(o.attention.decisions).toBe(0);
    // Thema erledigt, Entscheidung im Thema und in der Liste
    let d = (await as(ana).get(`/api/topics/${topic}`)).data;
    expect(d.topic.resolvedAt).toBeTruthy();
    expect(d.topic.decision).toMatchObject({ id: first, ref: null });
    expect(d.decisions).toHaveLength(1);
    // Rückweg: Notiz → Thema mit Entscheidungstext; Folgeaufgabe → Thema
    const linked = (await as(ana).get(`/api/projects/${pid}/links?kind=page&id=${page.id}`)).data.items;
    expect(linked).toEqual([expect.objectContaining({ kind: 'topic', id: topic, decision: 'Hell, mit Akzent Mennige.' })]);
    const origins = (await as(ana).get(`/api/tasks/${r.data.taskId}/links`)).data.items;
    expect(origins).toEqual([expect.objectContaining({ kind: 'topic', id: topic })]);
    // Seite umbenannt: der damalige Titel bleibt verständlich
    await as(ana).patch(`/api/pages/${page.id}`, { opId: op(), expectedVersion: page.version, patch: { title: 'Briefing (alt)' } });
    // spätere Entscheidung
    const second = randomUUID();
    await as(ana).post(`/api/topics/${topic}/decisions`, { opId: op(), id: second, text: 'Doch dunkel für den Kopf.' });
    d = (await as(ana).get(`/api/topics/${topic}`)).data;
    expect(d.decisions.map((x: { id: string; superseded: boolean; text: string }) => [x.id, x.superseded])).toEqual([
      [second, false],
      [first, true],
    ]);
    expect(d.decisions[1]).toMatchObject({ text: 'Hell, mit Akzent Mennige.', ref: { title: 'Briefing Gestaltung', available: true } });
    // gleiche opId: gleiches Ergebnis; Thema weg → 404
    expect((await as(ana).post(`/api/topics/${randomUUID()}/decisions`, { opId: op(), id: randomUUID(), text: 'x' })).status).toBe(404);
    expect((await as(ana).post(`/api/topics/${topic}/decisions`, { opId: op(), id: randomUUID(), text: '' })).status).toBe(400);
  });

  it('F09: Bezug in einem verborgenen Bereich bleibt verborgen', async () => {
    const area = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Vertraulich' })).data;
    await as(ana).patch(`/api/areas/${area.id}`, { opId: op(), expectedVersion: area.version, patch: { visibility: 'team' } });
    const page = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Angebot intern', areaId: area.id })).data;
    const topic = randomUUID();
    await as(ana).post(`/api/projects/${pid}/topics`, { opId: op(), id: topic, title: 'Preis', body: 'Welcher Preis?', decisionNeeded: true });
    expect((await as(ben).post(`/api/topics/${topic}/decisions`, { opId: op(), id: randomUUID(), text: 'x', ref: { kind: 'page', id: page.id } })).status).toBe(404);
    await as(ana).post(`/api/topics/${topic}/decisions`, { opId: op(), id: randomUUID(), text: 'Wie besprochen.', ref: { kind: 'page', id: page.id } });
    const forBen = (await as(ben).get(`/api/topics/${topic}`)).data;
    expect(forBen.decisions[0]).toMatchObject({ text: 'Wie besprochen.', ref: null });
    expect((await as(ana).get(`/api/topics/${topic}`)).data.decisions[0].ref).toMatchObject({ title: 'Angebot intern', available: true });
    expect(JSON.stringify(forBen)).not.toContain('Angebot intern');
  });
});
