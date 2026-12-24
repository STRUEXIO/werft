import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * ADR 0112 (check 0.111 F01): Derivative work never becomes visible to more people than its occasion. A content
 * in a team area only creates the task in a list of the same area; more open targets → 422 `unsafe_target`, no
 * list there → 422 `no_safe_list` (with `safeList: true` the server creates it in the same step).
 */
dbDescribe('Derivatives do not expand view', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User; // Management, in the team area
  let ben: User; // Member outside the team area
  let pid: string;
  let area: string;
  let general: string; // General list
  const as = (u: User) => client(app, u.cookie);
  const titles = async (u: User) => ((await as(u).get(`/api/projects/${pid}/tasks?state=open`)).data.items as { title: string }[]).map((x) => x.title);

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['overview', 'events', 'intake', 'talk', 'docs', 'goals', 'approvals', 'files'] } });
    const a = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Personal' })).data;
    await as(ana).patch(`/api/areas/${a.id}`, { opId: op(), expectedVersion: a.version, patch: { visibility: 'team' } });
    area = a.id;
    general = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists[0].id;
  });

  it('Event in the team area → “Preparation as a task”: never in the general list; list in the area on request', async () => {
    const ev = randomUUID();
    expect((await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: ev, title: 'Kündigungsgespräch Kim', areaId: area, when: { allDay: true, startDay: '2027-03-15' } })).status).toBe(201);
    expect((await as(ben).get(`/api/events/${ev}`)).status).toBe(404);
    // without list in the area: no silent “general”
    const r0 = await as(ana).post(`/api/events/${ev}/tasks`, { opId: op(), title: 'Gespräch Kim vorbereiten' });
    expect(r0.status).toBe(422);
    expect(r0.data.code).toBe('no_safe_list');
    // Selected explicitly more open list: rejected
    const r1 = await as(ana).post(`/api/events/${ev}/tasks`, { opId: op(), title: 'Gespräch Kim vorbereiten', listId: general });
    expect(r1.status).toBe(422);
    expect(r1.data.code).toBe('unsafe_target');
    // Create a list in the area
    const r2 = await as(ana).post(`/api/events/${ev}/tasks`, { opId: op(), title: 'Gespräch Kim vorbereiten', safeList: true, daysBefore: 3 });
    expect(r2.status).toBe(201);
    const lists = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists as { id: string; areaId: string | null; name: string }[];
    const inArea = lists.find((l) => l.areaId === area)!;
    expect(inArea.name).toBe('Aufgaben Personal');
    expect(r2.data.listId).toBe(inArea.id);
    // Ben sees neither task nor list, not even about search or direct call
    expect((await as(ben).get(`/api/tasks/${r2.data.id}`)).status).toBe(404);
    expect(await titles(ben)).not.toContain('Gespräch Kim vorbereiten');
    expect(((await as(ben).get(`/api/projects/${pid}/snapshot`)).data.lists as { id: string }[]).map((l) => l.id)).not.toContain(inArea.id);
    expect(JSON.stringify((await as(ben).get('/api/search?q=Gespr%C3%A4ch')).data)).not.toContain('Kim');
    // The second call uses the existing list – no other
    const r3 = await as(ana).post(`/api/events/${ev}/tasks`, { opId: op(), title: 'Raum buchen', safeList: true });
    expect(r3.data.listId).toBe(inArea.id);
    expect(((await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists as { areaId: string | null }[]).filter((l) => l.areaId === area)).toHaveLength(1);
    // Repeated identical call: same response, no second task
    const opId = op();
    const a1 = await as(ana).post(`/api/events/${ev}/tasks`, { opId, title: 'Unterlagen sammeln' });
    const a2 = await as(ana).post(`/api/events/${ev}/tasks`, { opId, title: 'Unterlagen sammeln' });
    expect(a1.data.id).toBe(a2.data.id);
  });

  it('Task, topic, note, decision, goal in the team area: task only in the same area', async () => {
    const before = await titles(ben);
    // Record
    const it0 = randomUUID();
    await as(ana).post(`/api/projects/${pid}/intake`, { opId: op(), id: it0, subject: 'Bewerbung Lea', areaId: area });
    expect((await as(ana).post(`/api/intake/${it0}/tasks`, { opId: op(), title: 'Lea einladen', listId: general })).data.code).toBe('unsafe_target');
    expect((await as(ana).post(`/api/intake/${it0}/tasks`, { opId: op(), title: 'Lea einladen' })).status).toBe(201);
    // Topic
    const tp = randomUUID();
    await as(ana).post(`/api/projects/${pid}/topics`, { opId: op(), id: tp, title: 'Gehaltsrunde', body: 'Vertraulich', areaId: area });
    expect((await as(ana).post(`/api/topics/${tp}/task`, { opId: op(), title: 'Gehaltsrunde vorbereiten', listId: general })).data.code).toBe('unsafe_target');
    expect((await as(ana).post(`/api/topics/${tp}/task`, { opId: op(), title: 'Gehaltsrunde vorbereiten' })).status).toBe(201);
    // Decision on the subject with follow-up task
    const dec = await as(ana).post(`/api/topics/${tp}/decisions`, { opId: op(), id: randomUUID(), text: 'Runde im Mai', followUp: { title: 'Mai-Runde planen' } });
    expect(dec.status).toBe(201);
    // Note
    const pg = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), id: randomUUID(), title: 'Personalplanung', areaId: area })).data;
    expect((await as(ana).post(`/api/pages/${pg.id}/task`, { opId: op(), title: 'Stellen prüfen', listId: general, quote: 'x' })).data.code).toBe('unsafe_target');
    expect((await as(ana).post(`/api/pages/${pg.id}/task`, { opId: op(), title: 'Stellen prüfen', quote: 'x' })).status).toBe(201);
    // Request for a decision
    const dq = randomUUID();
    expect((await as(ana).post(`/api/projects/${pid}/decisions`, { opId: op(), id: dq, question: 'Befristung verlängern?', responsibleId: ana.id, areaId: area })).status).toBe(201);
    expect((await as(ana).post(`/api/decisions/${dq}/tasks`, { opId: op(), title: 'Vertrag aufsetzen', listId: general })).data.code).toBe('unsafe_target');
    expect((await as(ana).post(`/api/decisions/${dq}/tasks`, { opId: op(), title: 'Vertrag aufsetzen' })).status).toBe(201);
    // Objective
    const g = randomUUID();
    expect((await as(ana).post(`/api/projects/${pid}/goals`, { opId: op(), id: g, title: 'Fluktuation senken', areaId: area })).status).toBe(201);
    expect((await as(ana).post(`/api/projects/${pid}/goals/${g}/measures`, { opId: op(), title: 'Austrittsgespräche führen', listId: general })).data.code).toBe('unsafe_target');
    expect((await as(ana).post(`/api/projects/${pid}/goals/${g}/measures`, { opId: op(), title: 'Austrittsgespräche führen' })).status).toBe(201);

    // Ben sees none of the derived tasks, no notification, no history with titles
    expect(await titles(ben)).toEqual(before);
    const benNotes = JSON.stringify((await as(ben).get('/api/notifications')).data);
    for (const x of ['Lea', 'Gehalt', 'Mai-Runde', 'Stellen', 'Vertrag', 'Austritt']) expect(benNotes).not.toContain(x);
    const benAct = JSON.stringify((await as(ben).get(`/api/projects/${pid}/activity`)).data ?? {});
    for (const x of ['Lea einladen', 'Gehaltsrunde vorbereiten', 'Mai-Runde', 'Stellen prüfen', 'Vertrag aufsetzen', 'Austrittsgespräche']) expect(benAct).not.toContain(x);
    // Ana sees everything in the list of the area
    expect(await titles(ana)).toEqual(expect.arrayContaining(['Lea einladen', 'Gehaltsrunde vorbereiten', 'Mai-Runde planen', 'Stellen prüfen', 'Vertrag aufsetzen', 'Austrittsgespräche führen']));
  });

  it('Event in the general area: unchanged – standard list, freely selectable list', async () => {
    const ev = randomUUID();
    await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: ev, title: 'Sommerfest', when: { allDay: true, startDay: '2027-07-10' } });
    const r = await as(ana).post(`/api/events/${ev}/tasks`, { opId: op(), title: 'Grill leihen' });
    expect(r.status).toBe(201);
    expect(r.data.listId).toBe(general);
    expect(await titles(ben)).toContain('Grill leihen');
  });
});
