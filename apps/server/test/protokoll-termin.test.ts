import { requestContext } from '../src/platform/request.js';
import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { templateContent } from '../src/modules/docs/noteMetadata.js';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

it.each([
  ['en', 'Preparation', 'Discussed', 'Decisions', 'Tasks'],
  ['de', 'Vorbereitung', 'Besprochen', 'Entscheidungen', 'Aufgaben'],
] as const)('ADR 0226: the %s meeting template places the event first and the agenda under discussion', (lang, prep, discussion, decisions, tasks) => {
  requestContext.run({ method: 'GET', path: '/', lang }, () => {
    const json = templateContent('meeting', { id: 'e1', agenda: [{ time: '18:00', title: 'Welcome' }, { time: null, title: 'Budget 2027' }] });
    expect(json.content![0]).toEqual({ type: 'werftEmbed', attrs: { kind: 'event', ref: 'e1', filter: 'open' } });
    const heads = json.content!.filter((n) => n.type === 'heading').map((n) => `${n.attrs!.level}:${n.content![0]!.text}`);
    expect(heads).toEqual([`2:${prep}`, `2:${discussion}`, '3:18:00 Welcome', '3:Budget 2027', `2:${decisions}`, `2:${tasks}`]);
    // With no agenda, only the event embed is added.
    expect(templateContent('meeting', { id: 'e1', agenda: [] }).content!.length).toBe(templateContent('meeting').content!.length + 1);
  });
});

dbDescribe('ADR 0226: Meeting minutes for an event', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User;
  let ben: User;
  let pid: string;
  let other: string;
  let area: string;
  const as = (u: User) => client(app, u.cookie);

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Vorstand' })).data.id;
    other = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Anderes' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    for (const id of [pid, other]) {
      const p = (await as(ana).get(`/api/projects/${id}`)).data;
      await as(ana).patch(`/api/projects/${id}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['events', 'docs'] } });
    }
    const a = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Vertraulich' })).data;
    await as(ana).patch(`/api/areas/${a.id}`, { opId: op(), expectedVersion: a.version, patch: { visibility: 'team' } });
    area = a.id;
  });

  it('creates the note with expiration and embedding and links it to the event', async () => {
    const ev = randomUUID();
    expect((await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: ev, title: 'Vorstandssitzung', when: { allDay: true, startDay: '2027-01-20' } })).status).toBe(201);
    const e = (await as(ana).get(`/api/events/${ev}`)).data;
    const upd = await as(ana).patch(`/api/events/${ev}`, { opId: op(), expectedVersion: e.version, patch: { agenda: [{ id: 'a1', time: '18:00', title: 'Bericht Geschäftsstelle' }, { id: 'a2', time: null, title: 'Haushalt 2027' }] } });
    expect(upd.status).toBe(200);
    const id = randomUUID();
    const r = await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), id, title: 'Vorstandssitzung', noteDate: '2027-01-20', eventId: ev });
    expect(r.status).toBe(201);
    const md = await (await app.request(`/api/pages/${id}/export?format=md`, { headers: { cookie: ana.cookie } })).text();
    expect(md).toContain('### 18:00 Bericht Geschäftsstelle');
    expect(md).toContain('### Haushalt 2027');
    expect(md).toContain('## Entscheidungen');
    const links = (await as(ana).get(`/api/projects/${pid}/links?kind=event&id=${ev}`)).data.items as { kind: string; id: string }[];
    expect(links.some((l) => l.kind === 'page' && l.id === id)).toBe(true);
  });

  it('Date from another project or without sight: 404, no page', async () => {
    const foreign = randomUUID();
    await as(ana).post(`/api/projects/${other}/events`, { opId: op(), id: foreign, title: 'Fremd' });
    const id1 = randomUUID();
    expect((await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), id: id1, eventId: foreign })).status).toBe(404);
    const hidden = randomUUID();
    await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: hidden, title: 'Personalgespräch', areaId: area });
    const id2 = randomUUID();
    expect((await as(ben).post(`/api/projects/${pid}/pages`, { opId: op(), id: id2, eventId: hidden })).status).toBe(404);
    const pages = (await as(ana).get(`/api/projects/${pid}/pages`)).data.items as { id: string }[];
    expect(pages.map((p) => p.id)).not.toContain(id1);
    expect(pages.map((p) => p.id)).not.toContain(id2);
  });
});
