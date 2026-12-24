import { beforeAll, expect, it } from 'vitest';
import { CATALOG } from '../src/modules/blueprints/catalog.js';
import { PLANS } from '../src/modules/blueprints/catalog-plans.js';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

it('Templates with schedule, guest list or material list are valid (date in the same part, tool on)', () => {
  const bp = CATALOG.find((b) => b.key === 'T114')!;
  expect(bp.runSheets[0]!.event).toBe('event');
  expect(bp.tools).toContain('people');
});

dbDescribe('Templates bring schedule, guest list and material list (ADR 0353)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, ws: string;
  let ana: { cookie: string; id: string };
  const c = () => client(app, ana.cookie);
  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    ws = s.workspaceId;
    ana = await inviteNewUser(app, s.cookie, ws, 'bankett@werft.test');
  });

  it('Banquet: plan, guest list and material hang on the date and follow the day of the event', async () => {
    const pid = (await c().post(`/api/workspaces/${ws}/blueprints/T114/install`, { opId: op(), name: 'Weihnachtsfeier Müller AG', anchors: {}, roles: {}, modules: [] })).data.id;
    const sheets = (await c().get(`/api/projects/${pid}/runsheets`)).data.items;
    expect(sheets).toHaveLength(1);
    const ev = (await c().get(`/api/projects/${pid}/events`)).data.items[0];
    expect(sheets[0]).toMatchObject({ title: 'Ablauf Veranstaltung', eventId: ev.id, start: '18:00' });
    expect(sheets[0].columns.map((x: { name: string }) => x.name)).toEqual(['Küche', 'Service']);
    const col = sheets[0].columns.find((x: { name: string }) => x.name === 'Küche').id;
    expect(sheets[0].rows.find((r: { title: string }) => r.title === 'Vorspeise').extra[col]).toBe('Pass besetzt');
    const seating = (await c().get(`/api/events/${ev.id}/seating`)).data;
    expect(seating.menus).toEqual(['Fleisch', 'Fisch', 'Vegetarisch', 'Vegan', 'Kinder']);
    const mats = (await c().get(`/api/projects/${pid}/materials`)).data.items;
    expect(mats[0]).toMatchObject({ title: 'Mietmaterial und Ausstattung', eventId: ev.id });

    // Enter the event day: Date gets date, plan and material follow
    const plan = (await c().get(`/api/projects/${pid}/plan`)).data;
    expect((await c().put(`/api/projects/${pid}/anchors/tag`, { opId: op(), expectedVersion: plan.version, date: '2027-12-10' })).status).toBe(200);
    const after = (await c().get(`/api/projects/${pid}/runsheets`)).data.items[0];
    expect(after).toMatchObject({ day: '2027-12-10', start: '18:00' });
    const m2 = (await c().get(`/api/projects/${pid}/materials`)).data.items[0];
    expect(m2).toMatchObject({ outDay: '2027-12-10', backDay: '2027-12-10' });
    // Postpone event by two days: Plan moves with
    const plan2 = (await c().get(`/api/projects/${pid}/plan`)).data;
    await c().put(`/api/projects/${pid}/anchors/tag`, { opId: op(), expectedVersion: plan2.version, date: '2027-12-12' });
    expect((await c().get(`/api/projects/${pid}/runsheets`)).data.items[0].day).toBe('2027-12-12');
  });

  it('Every revised template lays out its plans – date, tools and columns fit', async () => {
    for (const [key, plan] of Object.entries(PLANS)) {
      if (!plan.runSheets && !plan.materialLists && !plan.guestLists) continue;
      const r = await c().post(`/api/workspaces/${ws}/blueprints/${key}/install`, { opId: op(), name: `Test ${key}`, anchors: {}, roles: {}, modules: [] });
      expect(r.status, `${key}: ${JSON.stringify(r.data)}`).toBe(201);
      const pid = r.data.id;
      const sheets = (await c().get(`/api/projects/${pid}/runsheets`)).data.items as { eventId: string | null; rows: unknown[] }[];
      expect(sheets.length, key).toBe(plan.runSheets?.length ?? 0);
      for (const sh of sheets) expect(sh.eventId, key).toBeTruthy();
      if (plan.materialLists) expect((await c().get(`/api/projects/${pid}/materials`)).data.items.length, key).toBe(plan.materialLists.length);
      const bp = CATALOG.find((b) => b.key === key)!;
      expect(bp.changes, key).toBeTruthy();
    }
  });

  it('multi-day: Day plans are on day 1, day 2 and the last day and stay there (ADR 0354)', async () => {
    const pid = (await c().post(`/api/workspaces/${ws}/blueprints/T11/install`, { opId: op(), name: 'Zeltlager', anchors: { anreise: '2027-07-26', abreise: '2027-07-31' }, roles: {}, modules: [] })).data.id;
    const days = async () => Object.fromEntries(((await c().get(`/api/projects/${pid}/runsheets`)).data.items as { title: string; day: string }[]).map((x) => [x.title, x.day]));
    expect(await days()).toEqual({ Anreisetag: '2027-07-26', 'Programmtag (Vorlage für jeden Tag)': '2027-07-27', Abreisetag: '2027-07-31' });
    // Departure one day later: only the day of departure is
    let plan = (await c().get(`/api/projects/${pid}/plan`)).data;
    expect((await c().put(`/api/projects/${pid}/anchors/abreise`, { opId: op(), expectedVersion: plan.version, date: '2027-08-01' })).status).toBe(200);
    expect(await days()).toEqual({ Anreisetag: '2027-07-26', 'Programmtag (Vorlage für jeden Tag)': '2027-07-27', Abreisetag: '2027-08-01' });
    // Program day by hand on the 29th – after that he only walks with the event
    const prog = ((await c().get(`/api/projects/${pid}/runsheets`)).data.items as { id: string; title: string; version: number }[]).find((x) => x.title.startsWith('Programmtag'))!;
    await c().patch(`/api/runsheets/${prog.id}`, { opId: op(), expectedVersion: prog.version, patch: { day: '2027-07-29' } });
    plan = (await c().get(`/api/projects/${pid}/plan`)).data;
    await c().put(`/api/projects/${pid}/anchors/anreise`, { opId: op(), expectedVersion: plan.version, date: '2027-07-27' });
    expect(await days()).toEqual({ Anreisetag: '2027-07-27', 'Programmtag (Vorlage für jeden Tag)': '2027-07-30', Abreisetag: '2027-08-01' });
  });

  it('Copy for the next day continues to follow the event (day 3, day 4...)', async () => {
    const pid = (await c().post(`/api/workspaces/${ws}/blueprints/T64/install`, { opId: op(), name: 'Akademie', anchors: { kursbeginn: '2027-08-02' }, roles: {}, modules: [] })).data.id;
    const all = async () => (await c().get(`/api/projects/${pid}/runsheets`)).data.items as { id: string; title: string; day: string; dayFrom: string | null; dayOffset: number }[];
    const tag = (await all()).find((x) => x.title.startsWith('Kurstag'))!;
    expect(tag).toMatchObject({ day: '2027-08-03', dayFrom: 'start', dayOffset: 1 });
    const k = await c().post(`/api/runsheets/${tag.id}/copy`, { opId: op() });
    expect(k.status, JSON.stringify(k.data)).toBe(201);
    expect(k.data).toMatchObject({ title: 'Kurstag · Tag 3', day: '2027-08-04', dayFrom: 'start', dayOffset: 2 });
    expect(k.data.rows.length).toBe(7);
    const k2 = await c().post(`/api/runsheets/${k.data.id}/copy`, { opId: op() });
    expect(k2.data).toMatchObject({ title: 'Kurstag · Tag 4', day: '2027-08-05' });
    const plan = (await c().get(`/api/projects/${pid}/plan`)).data;
    await c().put(`/api/projects/${pid}/anchors/kursbeginn`, { opId: op(), expectedVersion: plan.version, date: '2027-08-09' });
    const days = Object.fromEntries((await all()).map((x) => [x.title, x.day]));
    expect(days).toMatchObject({ 'Erster Kurstag': '2027-08-09', 'Kurstag (Vorlage für jeden Tag)': '2027-08-10', 'Kurstag · Tag 3': '2027-08-11', 'Kurstag · Tag 4': '2027-08-12', 'Abschlusstag mit Präsentation': '2027-08-13' });
  });

  it('Year of the Board: two additional meetings are added – date, preparation and agenda for each meeting', async () => {
    const pid = (await c().post(`/api/workspaces/${ws}/blueprints/T69/install`, { opId: op(), name: 'Vorstand 2027', anchors: { jahresbeginn: '2027-01-01' }, roles: {}, modules: [] })).data.id;
    const read = async () => (await c().get(`/api/projects/${pid}/plan/manage`)).data;
    for (const [n, day] of [[5, '2027-07-01'], [6, '2027-11-15']] as const) {
      const r = await c().post(`/api/projects/${pid}/plan/modules/weitere-sitzung/apply`, { opId: op(), expectedVersion: (await read()).plan.version, label: `Sitzung ${n}`, anchorDates: { sitzungstag: day } });
      expect(r.status, JSON.stringify(r.data)).toBe(200);
    }
    const events = (await c().get(`/api/projects/${pid}/events`)).data.items as { id: string; title: string; startDay: string }[];
    const extra = events.filter((e) => !/Vorstandssitzung \d|Klausur/.test(e.title));
    expect(extra.map((e) => e.startDay).sort()).toEqual(['2027-07-01', '2027-11-15']);
    const sheets = (await c().get(`/api/projects/${pid}/runsheets`)).data.items as { title: string; eventId: string; day: string }[];
    expect(sheets).toHaveLength(6);
    expect(sheets.filter((s) => extra.some((e) => e.id === s.eventId)).map((s) => s.day).sort()).toEqual(['2027-07-01', '2027-11-15']);
  });
});
