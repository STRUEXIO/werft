import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/** ADR 0239: Personenfeld mit mehreren Personen, Feldart „Termin“, Felder auf Karten */
dbDescribe('Eigene Felder: mehrere Personen, Termin, auf Karten (ADR 0239)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User;
  let ben: User;
  let pid: string;
  let listId: string;
  let taskId: string;
  let hosts: { id: string; version: number; multiple?: boolean; showOnCard?: boolean };
  let lena: string;
  let max: string;
  const as = (u: User) => client(app, u.cookie);
  const set = (values: Record<string, unknown>) => as(ana).patch(`/api/tasks/${taskId}/fields`, { opId: op(), set: values });
  const roles = async () => ((await as(ana).get(`/api/projects/${pid}/task-contacts`)).data.items as { taskId: string; contactId: string; roles: string[] }[]).filter((x) => x.taskId === taskId).map((x) => x.contactId).sort();

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    const p = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Digilog' })).data;
    pid = p.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['people', 'events'] } });
    listId = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists[0].id;
    taskId = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Thema: KI im Unterricht', listId })).data.id;
    lena = randomUUID();
    max = randomUUID();
    await as(ana).post(`/api/projects/${pid}/people`, { opId: op(), id: lena, name: 'Lena Brandt' });
    await as(ana).post(`/api/projects/${pid}/people`, { opId: op(), id: max, name: 'Max Muster' });
    const f = await as(ana).post(`/api/projects/${pid}/fields`, { opId: op(), name: 'Hosts', kind: 'person', source: 'both', multiple: true, showOnCard: true });
    expect(f.status).toBe(201);
    hosts = f.data;
  });

  it('mehrere Personen: Liste aus Mitgliedern und Personen ohne Konto; Rollen je Kontakt; Filter findet jede', async () => {
    expect(hosts).toMatchObject({ multiple: true, showOnCard: true, source: 'both' });
    const r = await set({ [hosts.id]: [lena, ben.id, max, lena] });
    expect(r.status).toBe(200);
    expect(r.data.fields[hosts.id]).toEqual([lena, ben.id, max]);
    expect(await roles()).toEqual([lena, max].sort());
    // eine Person entfernen → ihre Rolle geht
    expect((await set({ [hosts.id]: [ben.id, max] })).data.fields[hosts.id]).toEqual([ben.id, max]);
    expect(await roles()).toEqual([max]);
    // Tabelle filtert nach jeder Person in der Liste
    const tbl = (await as(ana).get(`/api/projects/${pid}/table?field=${hosts.id}:${max}`)).data;
    expect(tbl.items.map((x: { id: string }) => x.id)).toEqual([taskId]);
    const none = (await as(ana).get(`/api/projects/${pid}/table?field=${hosts.id}:${lena}`)).data;
    expect(none.items).toEqual([]);
    // leere Liste = kein Wert
    expect((await set({ [hosts.id]: [] })).data.fields[hosts.id]).toBeUndefined();
    expect(await roles()).toEqual([]);
  });

  it('Mehrfachauswahl aus: je Aufgabe bleibt die erste Person; Listen in Einzelfeldern werden abgelehnt', async () => {
    await set({ [hosts.id]: [max, lena] });
    hosts = (await as(ana).patch(`/api/fields/${hosts.id}`, { opId: op(), expectedVersion: hosts.version, patch: { multiple: false } })).data;
    expect(hosts.multiple).toBeUndefined();
    expect((await as(ana).get(`/api/tasks/${taskId}`)).data.fields[hosts.id]).toBe(max);
    expect(await roles()).toEqual([max]);
    expect((await set({ [hosts.id]: [lena, max] })).status).toBe(422);
    const text = (await as(ana).post(`/api/projects/${pid}/fields`, { opId: op(), name: 'Notiz', kind: 'text', multiple: true })).status;
    expect(text).toBe(422);
  });

  it('Feldart Termin: Verweis auf einen Termin, sortiert nach dessen Tag; gelöschter Entwurf leert das Feld', async () => {
    const f = (await as(ana).post(`/api/projects/${pid}/fields`, { opId: op(), name: 'Digilog-Termin', kind: 'event' })).data;
    const e1 = randomUUID();
    const e2 = randomUUID();
    await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: e1, title: 'Digilog März', when: { allDay: true, startDay: '2027-03-10' } });
    await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: e2, title: 'Digilog Februar', when: { allDay: true, startDay: '2027-02-10' } });
    const t2 = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Thema: Robotik', listId })).data.id;
    expect((await set({ [f.id]: e1 })).data.fields[f.id]).toBe(e1);
    expect((await as(ana).patch(`/api/tasks/${t2}/fields`, { opId: op(), set: { [f.id]: e2 } })).status).toBe(200);
    expect((await set({ [f.id]: randomUUID() })).status).toBe(422);
    const sorted = (await as(ana).get(`/api/projects/${pid}/table?sort=f:${f.id}&dir=asc`)).data.items.map((x: { title: string }) => x.title);
    expect(sorted.slice(0, 2)).toEqual(['Thema: Robotik', 'Thema: KI im Unterricht']);
    // Entwurf ohne Datum anlegen, zuordnen, löschen → Feld leer
    const draft = randomUUID();
    await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: draft, title: 'Digilog offen' });
    await as(ana).patch(`/api/tasks/${t2}/fields`, { opId: op(), set: { [f.id]: draft } });
    expect((await as(ana).del(`/api/events/${draft}`, { opId: op() })).status).toBe(200);
    expect((await as(ana).get(`/api/tasks/${t2}`)).data.fields[f.id]).toBeUndefined();
  });

  it('Projekt duplizieren: Terminfeld zeigt auf den kopierten Termin; „mehrere“ und „auf Karten“ kommen mit', async () => {
    const copy = (await as(ana).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Digilog 2028', include: {} })).data.id as string;
    const snap = (await as(ana).get(`/api/projects/${copy}/snapshot`)).data;
    const f = snap.fields.find((x: { name: string }) => x.name === 'Digilog-Termin');
    const h = snap.fields.find((x: { name: string }) => x.name === 'Hosts');
    expect(h).toMatchObject({ showOnCard: true });
    const ev = (await as(ana).get(`/api/projects/${copy}/events`)).data.items as { id: string; title: string }[];
    const tasks = (await as(ana).get(`/api/projects/${copy}/table`)).data.items as { title: string; fields: Record<string, unknown> }[];
    const ki = tasks.find((x) => x.title === 'Thema: KI im Unterricht')!;
    expect(ev.find((e) => e.id === ki.fields[f.id])?.title).toBe('Digilog März');
  });

  it('ADR 0240: Serie jeden 2. Mittwoch um 16 Uhr; Terminfeld zeigt, welche Termine vergeben sind', async () => {
    const sid = randomUUID();
    const r = await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: sid, title: 'Digilog', when: { allDay: false, startDay: '2026-12-09', startTime: '16:00', endTime: '17:00' }, series: { unit: 'month', interval: 1, count: 4, by: 'nth' } });
    expect(r.status).toBe(201);
    const days = ((await as(ana).get(`/api/projects/${pid}/events`)).data.items as { title: string; startDay: string; startTime: string; id: string; series: { rule: { by?: string } } | null }[])
      .filter((e) => e.title === 'Digilog')
      .sort((a, b) => a.startDay.localeCompare(b.startDay));
    expect(days.map((e) => e.startDay)).toEqual(['2026-12-09', '2027-01-13', '2027-02-10', '2027-03-10']);
    expect(days.every((e) => e.startTime === '16:00' && e.series?.rule.by === 'nth')).toBe(true);
    // 30.12. liegt in der fünften Woche: „n-ter“ geht nicht, „letzter“ schon
    const bad = await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: randomUUID(), title: 'X', when: { allDay: true, startDay: '2026-12-30' }, series: { unit: 'month', interval: 1, count: 2, by: 'nth' } });
    expect(bad.status).toBe(422);
    expect((await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: randomUUID(), title: 'X', when: { allDay: true, startDay: '2026-12-30' }, series: { unit: 'week', interval: 1, count: 2, by: 'nth' } })).status).toBe(400);
    // Belegung
    const f = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.fields.find((x: { name: string }) => x.name === 'Digilog-Termin');
    await set({ [f.id]: days[1]!.id });
    const usage = (await as(ana).get(`/api/fields/${f.id}/event-usage`)).data.items as { eventId: string; title: string }[];
    expect(usage.find((u) => u.eventId === days[1]!.id)?.title).toBe('Thema: KI im Unterricht');
    expect(usage.some((u) => u.eventId === days[0]!.id)).toBe(false);
  });

  it('ADR 0241: Termin zeigt die Aufgaben aus Terminfeldern mit ihren Personen; die Aufgabe zeigt den Termin', async () => {
    const ev = ((await as(ana).get(`/api/projects/${pid}/events`)).data.items as { id: string; title: string; startDay: string }[]).find((e) => e.title === 'Digilog' && e.startDay === '2027-01-13')!;
    const links = (await as(ana).get(`/api/projects/${pid}/links?kind=event&id=${ev.id}`)).data.items as { kind: string; id: string; relation: string; fieldName?: string; fixed?: boolean; fieldValues?: { name: string; value: string }[] }[];
    const t = links.find((x) => x.id === taskId)!;
    expect(t).toMatchObject({ kind: 'task', relation: 'fieldOf', fieldName: 'Digilog-Termin', fixed: true });
    expect(t.fieldValues).toEqual([{ name: 'Hosts', value: 'Max Muster' }]);
    const back = (await as(ana).get(`/api/projects/${pid}/links?kind=task&id=${taskId}`)).data.items as { kind: string; id: string; relation: string; fieldName?: string }[];
    expect(back.find((x) => x.id === ev.id)).toMatchObject({ kind: 'event', relation: 'field', fieldName: 'Digilog-Termin' });
  });

  it('ADR 0243: zusätzlich verknüpft – Bezug trägt Feld-ID und „linked“; lösen = Verknüpfung weg und Feld leeren', async () => {
    const ev = ((await as(ana).get(`/api/projects/${pid}/events`)).data.items as { id: string; title: string; startDay: string }[]).find((e) => e.title === 'Digilog' && e.startDay === '2027-01-13')!;
    const f = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.fields.find((x: { name: string }) => x.name === 'Digilog-Termin');
    expect((await as(ana).put(`/api/projects/${pid}/links`, { opId: op(), from: { kind: 'task', id: taskId }, to: { kind: 'event', id: ev.id }, on: true })).status).toBe(200);
    const get = async () => ((await as(ana).get(`/api/projects/${pid}/links?kind=task&id=${taskId}`)).data.items as { id: string; relation: string | null; fieldId?: string; linked?: boolean; fixed?: boolean }[]).filter((x) => x.id === ev.id);
    expect(await get()).toEqual([expect.objectContaining({ relation: 'field', fieldId: f.id, linked: true, fixed: true })]);
    await as(ana).put(`/api/projects/${pid}/links`, { opId: op(), from: { kind: 'task', id: taskId }, to: { kind: 'event', id: ev.id }, on: false });
    const still = await get();
    expect(still[0]!.linked).toBeUndefined();
    await set({ [f.id]: null });
    expect(await get()).toEqual([]);
  });

  it('Termin-Feld braucht das Werkzeug Termine', async () => {
    const p = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.project;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['people'] } });
    expect((await as(ana).post(`/api/projects/${pid}/fields`, { opId: op(), name: 'Termin 2', kind: 'event' })).status).toBe(422);
  });
});
