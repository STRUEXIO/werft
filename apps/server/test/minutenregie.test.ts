import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/** ADR 0342: run sheet – plan, edit, live control, PDF, share link for service providers */
dbDescribe('Minute-by-minute schedule', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, pid: string, project: { id: string; version: number };
  let ana: { cookie: string; id: string };
  const c = () => client(app, ana.cookie);
  const rows = [
    { id: 's1', kind: 'section', title: 'Trauung' },
    { id: 'a', title: 'Einzug', minutes: 10, who: 'Musik', cue: 'Ansage: Bitte erheben' },
    { id: 'b', title: 'Freie Trauung', minutes: 35, who: 'Redner' },
    { id: 'c', title: 'Sektempfang', minutes: 45, fixed: '15:00', who: 'Catering', place: 'Terrasse' },
  ];
  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const setup = await setupInstance(app);
    ana = await inviteNewUser(app, setup.cookie, setup.workspaceId, 'regie@werft.test');
    project = (await c().post(`/api/workspaces/${setup.workspaceId}/projects`, { opId: op(), name: 'Hochzeit Klein' })).data;
    pid = project.id;
    const p = await c().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: project.version, patch: { tools: ['events'] } });
    project = p.data;
  });

  let id: string, version: number;
  it('Create with lines; default values; change with version check', async () => {
    const r = await c().post(`/api/projects/${pid}/runsheets`, { opId: op(), title: 'Hochzeitstag', day: '2027-06-19', start: '14:00', rows });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(r.data.rows[0]).toMatchObject({ kind: 'section', minutes: 0, fixed: null, who: '' });
    expect(r.data.rows[3]).toMatchObject({ fixed: '15:00', place: 'Terrasse' });
    id = r.data.id;
    const u = await c().patch(`/api/runsheets/${id}`, { opId: op(), expectedVersion: r.data.version, patch: { notes: 'Regen: Scheune' } });
    expect(u.status).toBe(200);
    version = u.data.version;
    expect((await c().patch(`/api/runsheets/${id}`, { opId: op(), expectedVersion: r.data.version, patch: { notes: 'x' } })).status).toBe(409);
    expect((await c().patch(`/api/runsheets/${id}`, { opId: op(), expectedVersion: version, patch: { rows: [rows[1], rows[1]] } })).status).toBe(400);
    expect((await c().get(`/api/projects/${pid}/runsheets`)).data.items).toHaveLength(1);
  });

  it('live: Start, Next (double without effect), Back, End; version remains', async () => {
    const live = (action: string, from: string | null) => c().post(`/api/runsheets/${id}/live`, { opId: op(), action, from });
    let r = await live('start', null);
    expect(r.data.live).toMatchObject({ currentId: 'a', finishedAt: null });
    expect(r.data.version).toBe(version);
    r = await live('next', 'a');
    expect(r.data.live.currentId).toBe('b');
    r = await live('next', 'a'); // second device saw the old state
    expect(r.data.live.currentId).toBe('b');
    expect(r.data.live.log).toHaveLength(2);
    r = await live('back', 'b');
    expect(r.data.live).toMatchObject({ currentId: 'a' });
    expect(r.data.live.log).toHaveLength(1);
    await live('next', 'a');
    await live('next', 'b');
    r = await live('next', 'c');
    expect(r.data.live).toMatchObject({ currentId: null });
    expect(r.data.live.finishedAt).toBeTruthy();
    r = await live('reset', null);
    expect(r.data.live).toBeNull();
  });

  it('PDF', async () => {
    const r = await app.request(`/api/runsheets/${id}/pdf?who=Catering`, { headers: { cookie: ana.cookie } });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('application/pdf');
    expect(Buffer.from(await r.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('Release link for service providers: plan, live data, PDF; rests without events tool', async () => {
    const s = await c().post(`/api/projects/${pid}/shares`, { opId: op(), kind: 'runsheet', targetId: id });
    expect(s.status, JSON.stringify(s.data)).toBe(201);
    const token = s.data.url.split('/').pop();
    const v = await app.request(`/api/s/${token}`);
    expect(v.status).toBe(200);
    const view = (await v.json()) as { kind: string; runsheet: { rows: unknown[]; dataUrl: string; pdfUrl: string; live: unknown } };
    expect(view.kind).toBe('runsheet');
    expect(view.runsheet.rows).toHaveLength(4);
    expect(JSON.stringify(view)).not.toContain(ana.id);
    await c().post(`/api/runsheets/${id}/live`, { opId: op(), action: 'start', from: null });
    const d = await app.request(view.runsheet.dataUrl);
    expect(((await d.json()) as { live: { currentId: string } }).live.currentId).toBe('a');
    const pdf = await app.request(`${view.runsheet.pdfUrl}?who=Musik`);
    expect(pdf.status).toBe(200);
    // events tool off → link rests
    const cur = (await c().get(`/api/projects/${pid}`)).data;
    await c().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: (cur.project ?? cur).version, patch: { tools: ['files'] } });
    expect((await app.request(`/api/s/${token}`)).status).toBe(404);
    expect((await app.request(view.runsheet.dataUrl)).status).toBe(404);
  });
});
