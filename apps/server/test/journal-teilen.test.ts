import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { beforeAll, expect, it } from 'vitest';
import { db, schema as s } from '../src/platform/db/index.js';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/** ADR 0214: Projektjournal per Link – Intern-Markierung, mehrere Links, Projekt/Bereich, Umfang, Suche und Filter */
dbDescribe('Projektjournal per Link', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, ws: string, pid: string, owner: { cookie: string; id: string }, member: { cookie: string; id: string };
  let messe: string, halle: string, kern: string, taskId: string, imageId: string;
  const as = (u = owner) => client(app, u.cookie);
  const anon = () => client(app);
  const entry = async (extra: Record<string, unknown> = {}) => {
    const r = await as().post(`/api/projects/${pid}/journal`, { opId: op(), id: randomUUID(), title: 'Eintrag', kind: 'update', occurredOn: '2026-11-10', areaId: null, body: 'Text', bodyDoc: null, attachmentIds: [], ...extra });
    expect(r.status, JSON.stringify(r.data)).toBe(201); return r.data;
  };
  const upload = async (name = 'Foto.png', mime = 'image/png') => {
    const r = await app.request(`/api/projects/${pid}/talk-attachments?opId=${op()}`, { method: 'POST', headers: { cookie: owner.cookie, origin: 'http://localhost:3999', 'x-werft-upload': '1', 'x-file-name': name, 'content-type': mime }, body: 'bilddaten' });
    expect(r.status).toBe(201); return ((await r.json()) as { id: string }).id;
  };
  const share = async (targetId: string, journalScope?: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const r = await as().post(`/api/projects/${pid}/shares`, { opId: op(), kind: 'journal', targetId, ...(journalScope ? { journalScope } : {}), ...extra });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    return { ...r.data, path: `/api${new URL(r.data.url).pathname}` };
  };
  const titles = async (path: string, query = '') => {
    const r = await anon().get(`${path}/journal${query}`); expect(r.status, JSON.stringify(r.data)).toBe(200);
    return (r.data.items as { title: string }[]).map((x) => x.title).sort();
  };

  beforeAll(async () => {
    await resetDatabase(); app = await makeApp(); const setup = await setupInstance(app); ws = setup.workspaceId;
    owner = await inviteNewUser(app, setup.cookie, ws, 'lea@werft.test'); member = await inviteNewUser(app, setup.cookie, ws, 'tom@werft.test');
    pid = (await as().post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messeauftritt' })).data.id;
    expect((await as().post(`/api/projects/${pid}/members`, { opId: op(), userId: member.id })).status).toBe(201);
    const p = (await as().get(`/api/projects/${pid}`)).data;
    expect((await as().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['journal'] } })).status).toBe(200);
    messe = randomUUID(); halle = randomUUID(); kern = randomUUID();
    await as().post(`/api/projects/${pid}/areas`, { opId: op(), id: messe, name: 'Messe' });
    await as().post(`/api/projects/${pid}/areas`, { opId: op(), id: halle, name: 'Halle 3', parentId: messe });
    const k = (await as().post(`/api/projects/${pid}/areas`, { opId: op(), id: kern, name: 'Kernteam' })).data;
    expect((await as().patch(`/api/areas/${kern}`, { opId: op(), expectedVersion: k.version, patch: { visibility: 'team' } })).status).toBe(200);
    taskId = (await as().post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Standbau beauftragen' })).data.id;
    imageId = await upload();
    await entry({ title: 'Kickoff', kind: 'meeting', occurredOn: '2026-10-01', body: `Mit <@${member.id}> besprochen` });
    await entry({ title: 'Standentwurf', kind: 'decision', occurredOn: '2026-11-02', areaId: messe, source: { kind: 'task', id: taskId }, attachmentIds: [imageId],
      bodyDoc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Siehe ' }, { type: 'text', text: 'Aufgabe', marks: [{ type: 'link', attrs: { href: '/a/MES-1' } }] }, { type: 'text', text: ' und ' }, { type: 'text', text: 'Hersteller', marks: [{ type: 'link', attrs: { href: 'https://example.org/stand' } }] }, { type: 'mention', attrs: { id: member.id } }] }, { type: 'image', attrs: { src: `/api/talk-attachments/${imageId}?inline=1` } }] } });
    await entry({ title: 'Hallenplan', kind: 'update', occurredOn: '2026-11-05', areaId: halle });
    await entry({ title: 'Budgetstreit', kind: 'issue', occurredOn: '2026-11-06', internal: true });
    await entry({ title: 'Teamgeheimnis', kind: 'update', occurredOn: '2026-11-07', areaId: kern });
    const old = await entry({ title: 'Veraltet', kind: 'update', occurredOn: '2026-11-08' });
    expect((await as().patch(`/api/journal/${old.id}`, { opId: op(), expectedVersion: 1, archived: true })).status).toBe(200);
  });

  it('Intern-Markierung: anlegen, umschalten und filtern', async () => {
    const e = await entry({ title: 'Nur intern', internal: true });
    expect(e.internal).toBe(true);
    expect((await as().get(`/api/projects/${pid}/journal?internal=1`)).data.items.map((x: { title: string }) => x.title)).toEqual(expect.arrayContaining(['Nur intern', 'Budgetstreit']));
    const r = await as().patch(`/api/journal/${e.id}`, { opId: op(), expectedVersion: 1, internal: false });
    expect(r.status).toBe(200); expect(r.data.internal).toBe(false);
    expect((await as().get(`/api/projects/${pid}/journal?internal=0`)).data.items.some((x: { id: string }) => x.id === e.id)).toBe(true);
    expect((await as().patch(`/api/journal/${e.id}`, { opId: op(), expectedVersion: 2, archived: true })).status).toBe(200);
  });

  it('ganzes Projekt: ohne Interne, Archiv und Team-Bereiche; mehrere Links bleiben nebeneinander aktiv', async () => {
    const a = await share(pid, undefined, { label: 'Förderverein' });
    const b = await share(pid, { kinds: ['decision', 'meeting'] }, { label: 'Presse' });
    expect(a.label).toBe('Förderverein'); expect(a.journalScope).toMatchObject({ kinds: [], people: false, attachments: false });
    const listed = (await as().get(`/api/projects/${pid}/shares?kind=journal`)).data.items.map((x: { id: string }) => x.id);
    expect(listed).toEqual(expect.arrayContaining([a.id, b.id]));
    const view = await anon().get(a.path);
    expect(view.status).toBe(200);
    expect(view.data).toMatchObject({ kind: 'journal', title: 'Förderverein', project: 'Messeauftritt', journal: { area: null, people: false, attachments: false, links: false, areas: null, view: 'visual' } });
    expect(await titles(a.path)).toEqual(['Hallenplan', 'Kickoff', 'Standentwurf']);
    expect(await titles(b.path)).toEqual(['Kickoff', 'Standentwurf']);
    const raw = JSON.stringify((await anon().get(`${a.path}/journal`)).data);
    for (const secret of [member.id, owner.id, imageId, taskId, '/a/MES-1', 'Budgetstreit', 'Teamgeheimnis', 'Veraltet']) expect(raw).not.toContain(secret);
    expect(raw).toContain('Person'); expect(raw).toContain('https://example.org/stand');
  });

  it('Suche und Filter wirken nur innerhalb des Umfangs', async () => {
    const l = await share(pid, { kinds: ['decision', 'meeting', 'update'], from: '2026-11-01', areas: true, view: 'simple' });
    expect((await anon().get(l.path)).data.journal.view).toBe('simple');
    expect(await titles(l.path)).toEqual(['Hallenplan', 'Standentwurf']);
    expect(await titles(l.path, '?q=hallen')).toEqual(['Hallenplan']);
    expect(await titles(l.path, '?kind=decision')).toEqual(['Standentwurf']);
    expect(await titles(l.path, '?kind=meeting')).toEqual([]);
    expect(await titles(l.path, '?kind=issue')).toEqual([]);
    expect(await titles(l.path, '?until=2026-11-03')).toEqual(['Standentwurf']);
    expect(await titles(l.path, `?area=${halle}`)).toEqual(['Hallenplan']);
    expect(await titles(l.path, `?area=${kern}`)).toEqual([]);
    expect((await anon().get(`${l.path}/journal`)).data.total).toBe(2);
    const info = (await anon().get(l.path)).data.journal;
    expect(info.areas.map((x: { name: string }) => x.name)).toEqual(['Halle 3', 'Messe']);
    expect((await anon().get(`${l.path}/journal?from=kaputt`)).status).toBe(400);
  });

  it('Bereich: nur der Bereich samt Unterbereichen; Team-Bereiche lassen sich nicht teilen', async () => {
    const l = await share(messe, { areas: true });
    expect(l.title).toBe('Projektjournal · Messe');
    expect((await anon().get(l.path)).data.journal.area).toBe('Messe');
    expect(await titles(l.path)).toEqual(['Hallenplan', 'Standentwurf']);
    expect((await as().post(`/api/projects/${pid}/shares`, { opId: op(), kind: 'journal', targetId: kern })).status).toBe(422);
    // Wird ein Unterbereich „nur fürs Team“, verschwinden seine Einträge sofort aus dem Link
    await db.update(s.area).set({ visibility: 'team' }).where(eq(s.area.id, halle));
    expect(await titles(l.path)).toEqual(['Standentwurf']);
    await db.update(s.area).set({ visibility: 'project' }).where(eq(s.area.id, halle));
  });

  it('Personen, Anhänge und Verknüpfungen nur mit Freigabe; Dateien werden bei jedem Abruf geprüft', async () => {
    const off = await share(pid);
    const plain = (await anon().get(`${off.path}/journal?q=Standentwurf`)).data.items[0];
    expect(plain.html).not.toContain('<img'); expect(plain.files).toBeUndefined(); expect(plain.author).toBeUndefined(); expect(plain.links).toBeUndefined();
    expect((await app.request(`${off.path}/journal-files/${imageId}`)).status).toBe(404);

    const on = await share(pid, { people: true, attachments: true, links: true });
    const rich = (await anon().get(`${on.path}/journal?q=Standentwurf`)).data.items[0];
    expect(rich.author).toBe('lea'); expect(rich.html).toContain('tom');
    expect(rich.files).toHaveLength(1);
    expect(rich.origin).toEqual(expect.objectContaining({ kind: 'task', title: 'Standbau beauftragen', done: false })); expect(rich.links).toEqual([]);
    expect(rich.html).toContain(`/api/s/`); expect(rich.html).toContain('<img');
    expect(rich.html).toContain('rel="noopener noreferrer nofollow"');
    const img = await app.request(rich.files[0].previewUrl);
    expect(img.status).toBe(200); expect(img.headers.get('content-type')).toBe('image/png'); expect(img.headers.get('cache-control')).toContain('no-store');
    // Fremde Anhänge (andere Einträge, interne Einträge) gehen über diesen Link nie
    const other = await upload('Intern.png');
    await entry({ title: 'Interner Beleg', internal: true, attachmentIds: [other] });
    expect((await app.request(`${on.path}/journal-files/${other}`)).status).toBe(404);
    // Eintrag wird intern → der bekannte Dateipfad ist gesperrt
    const se = (await as().get(`/api/projects/${pid}/journal?q=Standentwurf`)).data.items[0];
    expect((await as().patch(`/api/journal/${se.id}`, { opId: op(), expectedVersion: se.version, internal: true })).status).toBe(200);
    expect((await app.request(rich.files[0].downloadUrl)).status).toBe(404);
    expect(await titles(on.path)).toEqual(['Hallenplan', 'Kickoff']);
    expect((await as().patch(`/api/journal/${se.id}`, { opId: op(), expectedVersion: se.version + 1, internal: false })).status).toBe(200);
    // Mit Personen: Namen statt „Person“
    const names = JSON.stringify((await anon().get(`${on.path}/journal?q=Kickoff`)).data);
    expect(names).not.toContain('Person'); expect(names).not.toContain(member.id);
  });

  it('Vorschau ohne Link, Umfang ändern mit Version, Passwort, Zurückziehen und Abschalten', async () => {
    const before = (await as().get(`/api/projects/${pid}/shares?kind=journal`)).data.items.length;
    const pre = await as().post(`/api/projects/${pid}/shares/journal-preview`, { targetId: pid, journalScope: { kinds: ['meeting'] } });
    expect(pre.status).toBe(200); expect(pre.data.page.items.map((x: { title: string }) => x.title)).toEqual(['Kickoff']);
    expect((await as().get(`/api/projects/${pid}/shares?kind=journal`)).data.items.length).toBe(before);
    expect((await as(member).post(`/api/projects/${pid}/shares/journal-preview`, { targetId: kern, journalScope: {} })).status).toBe(404);

    const l = await share(pid, undefined, { password: 'geheim' });
    expect((await anon().get(`${l.path}/journal`)).status).toBe(401);
    const pass = (await anon().post(`${l.path}/unlock`, { password: 'geheim' })).data.pass;
    expect((await app.request(`${l.path}/journal?p=${encodeURIComponent(pass)}`)).status).toBe(200);

    expect((await as().patch(`/api/shares/${l.id}`, { opId: op(), patch: { journalScope: { kinds: ['issue'] } } })).status).toBe(422);
    const upd = await as().patch(`/api/shares/${l.id}`, { opId: op(), expectedVersion: l.version, patch: { journalScope: { kinds: ['meeting'] }, label: 'Vorstand' } });
    expect(upd.status, JSON.stringify(upd.data)).toBe(200); expect(upd.data.label).toBe('Vorstand');
    const narrowed = (await (await app.request(`${l.path}/journal?p=${encodeURIComponent(pass)}`)).json()) as { items: { title: string }[] };
    expect(narrowed.items.map((x) => x.title)).toEqual(['Kickoff']);
    expect((await as().patch(`/api/shares/${l.id}`, { opId: op(), expectedVersion: l.version, patch: { label: 'Alt' } })).status).toBe(409);

    const other = await share(pid);
    const p = (await as().get(`/api/projects/${pid}`)).data;
    expect((await as().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: [] } })).status).toBe(200);
    expect((await anon().get(`${other.path}/journal`)).status).toBe(404);
    const p2 = (await as().get(`/api/projects/${pid}`)).data;
    expect((await as().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p2.version, patch: { tools: ['journal'] } })).status).toBe(200);
    expect((await anon().get(`${other.path}/journal`)).status).toBe(200);
    expect((await as().del(`/api/shares/${other.id}`, { opId: op() })).status).toBe(200);
    expect((await anon().get(`${other.path}/journal`)).status).toBe(404);
    expect((await anon().get(other.path)).status).toBe(404);
  });
});
