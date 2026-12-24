import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

dbDescribe('Projektjournal und Aufgabenstatistik', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, ws: string, pid: string;
  let owner: { cookie: string; id: string }, member: { cookie: string; id: string };
  const as = (u = owner) => client(app, u.cookie);
  const input = (extra = {}) => ({ opId: op(), id: randomUUID(), title: 'Rückmeldung der Agentur', kind: 'email', occurredOn: '2026-11-10', areaId: null, body: 'Freigabe eingegangen', bodyDoc: null, attachmentIds: [], ...extra });
  const upload = async () => {
    const r = await app.request(`/api/projects/${pid}/talk-attachments?opId=${op()}`, { method: 'POST', headers: { cookie: owner.cookie, origin: 'http://localhost:3999', 'x-werft-upload': '1', 'x-file-name': 'Logo.png', 'content-type': 'image/png' }, body: 'testimage' });
    expect(r.status).toBe(201); return (await r.json() as any).id as string;
  };
  beforeAll(async () => {
    await resetDatabase(); app = await makeApp(); const setup = await setupInstance(app); ws = setup.workspaceId;
    owner = await inviteNewUser(app, setup.cookie, ws, 'mara@werft.test'); member = await inviteNewUser(app, setup.cookie, ws, 'jan@werft.test');
    pid = (await as().post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Projektjournal' })).data.id;
    expect((await as().post(`/api/projects/${pid}/members`, { opId: op(), userId: member.id })).status).toBe(201);
    const p = (await as().get(`/api/projects/${pid}`)).data;
    expect((await as().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['overview', 'journal'], overviewBlocks: ['journal', 'statistics', 'state'] } })).status).toBe(200);
  });
  it('Formatierung, mehrere Bilder, Erwähnungen, Herkunft und idempotentes Speichern', async () => {
    const [a,b] = await Promise.all([upload(), upload()]);
    const task = (await as().post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Logo freigeben' })).data;
    const bodyDoc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Freigabe ', marks: [{ type: 'bold' }] }, { type: 'mention', attrs: { id: member.id } }] }, ...[a,b].map(id => ({ type: 'image', attrs: { src: `/api/talk-attachments/${id}?inline=1` } }))] };
    const request = input({ bodyDoc, attachmentIds: [a,b], source: { kind: 'task', id: task.id } });
    const r = await as().post(`/api/projects/${pid}/journal`, request); expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(r.data.bodyDoc).toEqual(bodyDoc); expect(r.data.attachments).toHaveLength(2);
    expect((await as().post(`/api/projects/${pid}/journal`, request)).data.id).toBe(r.data.id);
    expect((await as().get(`/api/projects/${pid}/journal`)).data.items.filter((x: any) => x.id === r.data.id)).toHaveLength(1);
    expect((await as().get(`/api/projects/${pid}/links?kind=task&id=${task.id}`)).data.items).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'journal', id: r.data.id })]));
    expect((await as(member).get('/api/notifications')).data.items).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'mention', journalId: r.data.id })]));
    expect((await app.request(`/api/talk-attachments/${a}?inline=1`, { headers: { cookie: member.cookie } })).status).toBe(200);
  });
  it('Test, Erkenntnis und Zitat bleiben eigenständige filterbare und exportierbare Journalarten', async () => {
    for (const kind of ['test', 'insight', 'quote'] as const) {
      const r = await as().post(`/api/projects/${pid}/journal`, input({ kind, title: 'Eigene Art ' + kind }));
      expect(r.status).toBe(201); expect(r.data.kind).toBe(kind);
      const list = (await as().get(`/api/projects/${pid}/journal?kind=${kind}`)).data.items;
      expect(list).toHaveLength(1); expect(list[0].id).toBe(r.data.id);
      const exported = await as().get(`/api/projects/${pid}/journal/export?format=html&kind=${kind}`);
      expect(exported.status).toBe(200); expect(exported.data.html).toContain({ test: 'Test', insight: 'Erkenntnis', quote: 'Zitat' }[kind]!);
    }
  });
  it('Autorenschutz, Versionskonflikt, Archiv und Wiederherstellung ohne Inhaltsverlust', async () => {
    const r = await as().post(`/api/projects/${pid}/journal`, input()); const id = r.data.id;
    expect((await as(member).patch(`/api/journal/${id}`, { opId: op(), expectedVersion: 1, title: 'Fremd geändert' })).status).toBe(403);
    expect((await as().patch(`/api/journal/${id}`, { opId: op(), expectedVersion: 1, title: 'Neue Fassung' })).status).toBe(200);
    expect((await as().patch(`/api/journal/${id}`, { opId: op(), expectedVersion: 1, title: 'Veraltete Fassung' })).status).toBe(409);
    expect((await as().patch(`/api/journal/${id}`, { opId: op(), expectedVersion: 2, archived: true })).status).toBe(200);
    expect((await as().get(`/api/projects/${pid}/journal`)).data.items.some((x: any) => x.id === id)).toBe(false);
    expect((await as().get(`/api/projects/${pid}/journal?archived=1`)).data.items.some((x: any) => x.id === id)).toBe(true);
    const restore = await as().patch(`/api/journal/${id}`, { opId: op(), expectedVersion: 3, archived: false });
    expect(restore.status).toBe(200); expect(restore.data.body).toBe('Freigabe eingegangen'); expect(restore.data.title).toBe('Neue Fassung');
  });
  it('verborgene Bereiche schützen Journal, Suche, Verweise, Medien und Benachrichtigungen', async () => {
    const area = (await as().post(`/api/projects/${pid}/areas`, { opId: op(), id: randomUUID(), name: 'Kernteam' })).data;
    expect((await as().patch(`/api/areas/${area.id}`, { opId: op(), expectedVersion: area.version, patch: { visibility: 'team' } })).status).toBe(200);
    const a = await upload();
    const secret = await as().post(`/api/projects/${pid}/journal`, input({ title: 'Geheimjournal', areaId: area.id, body: `<@${member.id}>`, attachmentIds: [a] })); expect(secret.status).toBe(201);
    expect((await as(member).get(`/api/journal/${secret.data.id}`)).status).toBe(404);
    expect(JSON.stringify((await as(member).get(`/api/projects/${pid}/journal`)).data)).not.toContain('Geheimjournal');
    expect(JSON.stringify((await as(member).get(`/api/search?q=Geheimjournal&project=${pid}`)).data)).not.toContain(secret.data.id);
    expect((await as(member).get(`/api/projects/${pid}/links?kind=journal&id=${secret.data.id}`)).status).toBe(404);
    expect((await app.request(`/api/talk-attachments/${a}`, { headers: { cookie: member.cookie } })).status).toBe(404);
    expect(JSON.stringify((await as(member).get('/api/notifications')).data)).not.toContain(secret.data.id);
    expect((await as(member).post(`/api/projects/${pid}/journal`, input({ areaId: area.id }))).status).toBe(404);
    expect((await as().del(`/api/areas/${area.id}`, { opId: op() })).status).toBe(200);
    expect((await as(member).get(`/api/journal/${secret.data.id}`)).data.areaId).toBe(null);
  });
  it('fremde Uploadentwürfe und projektfremde Quellen werden nicht übernommen', async () => {
    const a = await upload();
    expect((await as(member).post(`/api/projects/${pid}/journal`, input({ attachmentIds: [a] }))).status).toBe(404);
    const other = (await as().post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Anderes Projekt' })).data.id;
    const task = (await as().post(`/api/projects/${other}/tasks`, { opId: op(), title: 'Andere Aufgabe' })).data;
    expect((await as().post(`/api/projects/${pid}/journal`, input({ source: { kind: 'task', id: task.id } }))).status).toBe(404);
    const bad = input({ bodyDoc: { type: 'doc', content: [{ type: 'image', attrs: { src: 'https://example.org/tracker.png' } }] } });
    expect((await as().post(`/api/projects/${pid}/journal`, bad)).status).toBe(400);
  });
  it('Statistik zählt sichtbare Hauptaufgaben, Mehrfachzuständigkeiten und leere Tage korrekt', async () => {
    const other = (await as().post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Statistik' })).data.id;
    await as().post(`/api/projects/${other}/members`, { opId: op(), userId: member.id });
    const task = (await as().post(`/api/projects/${other}/tasks`, { opId: op(), title: 'Offen', dueDate: '2026-01-01' })).data;
    const second = (await as().post(`/api/projects/${other}/tasks`, { opId: op(), title: 'Erledigt' })).data;
    const soon = (await as().post(`/api/projects/${other}/tasks`, { opId: op(), title: 'Diese Woche', dueDate: '2026-11-20' })).data;
    await as().post(`/api/projects/${other}/tasks`, { opId: op(), title: 'Später', dueDate: '2026-11-30' });
    const { db, schema } = await import('../src/platform/db/index.js'); const { eq } = await import('drizzle-orm');
    await db.update(schema.task).set({ createdAt: new Date('2026-11-10T12:00:00Z') }).where(eq(schema.task.projectId, other));
    await db.update(schema.task).set({ completedAt: new Date('2026-11-12T12:00:00Z') }).where(eq(schema.task.id, second.id));
    await db.insert(schema.taskAssignee).values([...[owner, member].map(u => ({ workspaceId: ws, projectId: other, taskId: task.id, userId: u.id })), { workspaceId: ws, projectId: other, taskId: soon.id, userId: member.id }]);
    const r = await as().get(`/api/projects/${other}/statistics?today=2026-11-15`); expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data).toMatchObject({ total: 4, open: 3, done: 1, overdue: 1, dueWeek: 1 });
    expect(r.data.assignees.filter((x: any) => x.id)).toHaveLength(2);
    // ADR 0245: per person – due in the next seven days and overdue; later dates and unassigned work do not count
    expect(r.data.week.find((x: any) => x.id === member.id)).toMatchObject({ due: 1, overdue: 1 });
    expect(r.data.week.find((x: any) => x.id === owner.id)).toMatchObject({ due: 0, overdue: 1 });
    expect(r.data.trend).toHaveLength(28); expect(r.data.trend.find((x: any) => x.day === '2026-11-10').created).toBe(4);
    expect(r.data.trend.find((x: any) => x.day === '2026-11-12').completed).toBe(1);
    expect((await as().get(`/api/projects/${other}/statistics?today=2026-02-31`)).status).toBe(400);
  });
  it('Sortierung folgt Ereignisdatum; Filter und Projekteinstellung bleiben erhalten', async () => {
    const old = (await as().post(`/api/projects/${pid}/journal`, input({ title: 'Alter Anruf', kind: 'call', occurredOn: '2026-01-01' }))).data;
    const fresh = (await as().post(`/api/projects/${pid}/journal`, input({ title: 'Neuer Anruf', kind: 'call', occurredOn: '2026-11-15' }))).data;
    const list = (await as().get(`/api/projects/${pid}/journal?kind=call`)).data.items;
    expect(list.map((x: any) => x.id)).toEqual([fresh.id, old.id]);
    expect((await as().get(`/api/projects/${pid}/journal?q=Alter`)).data.items.map((x: any) => x.id)).toEqual([old.id]);
    expect((await as().get(`/api/projects/${pid}/journal?after=kaputt`)).status).toBe(400);
    expect((await as().get(`/api/projects/${pid}`)).data.overviewBlocks).toEqual(['journal','statistics','state']);
    const area = (await as().post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Journalbereich' })).data;
    expect((await as().put(`/api/journal/${fresh.id}/area`, { opId: op(), expectedVersion: 1, areaId: area.id })).data.areaId).toBe(area.id);
    expect((await as().put(`/api/journal/${fresh.id}/area`, { opId: op(), expectedVersion: 1, areaId: null })).status).toBe(409);
  });
  it('Cursor lädt auch gleichzeitige Einträge vollständig und ohne Duplikate', async () => {
    const { db, schema } = await import('../src/platform/db/index.js');
    await db.insert(schema.journalEntry).values(Array.from({ length: 55 }, (_, i) => ({ id: randomUUID(), workspaceId: ws, projectId: pid, title: `Seitentest ${i}`, kind: 'update' as const, occurredOn: '2026-11-15', authorId: owner.id })));
    const first = (await as().get(`/api/projects/${pid}/journal?q=Seitentest`)).data;
    expect(first.items).toHaveLength(50); expect(first.next).toBeTruthy();
    const last = (await as().get(`/api/projects/${pid}/journal?q=Seitentest&after=${first.next}`)).data;
    expect(last.items).toHaveLength(5); expect(last.next).toBeNull();
    expect(new Set([...first.items, ...last.items].map(x => x.id)).size).toBe(55);
  });
  it('Aufgaben-genauer Gast sieht nur seine Statistik und kein Projektmaterial', async () => {
    const task = (await as().post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Einzeln freigegeben' })).data;
    const inv = await as().post(`/api/projects/${pid}/guests`, { opId: op(), email: 'gast@extern.test', access: 'edit', wholeProject: false, taskIds: [task.id] });
    expect(inv.status, JSON.stringify(inv.data)).toBe(201);
    const token = inv.data.acceptUrl.split('/').pop();
    const accepted = await client(app).post(`/api/invitations/${token}/accept`, { name: 'Extern', password: 'geheim-1234' });
    expect(accepted.status).toBe(201); const guest = client(app, cookieFrom(accepted.res));
    expect((await guest.get(`/api/projects/${pid}/journal`)).data.items).toEqual([]);
    const stats = await guest.get(`/api/projects/${pid}/statistics?today=2026-11-15`);
    expect(stats.status).toBe(200); expect(stats.data.total).toBe(1);
    expect((await guest.post(`/api/projects/${pid}/journal`, input())).status).toBe(403);
  });
  it('Kontextquelle erbt den Aufgabenbereich und schützt verborgene Quellen', async () => {
    const area = (await as().post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Quellbereich' })).data;
    const list = (await as().post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Quellliste', areaId: area.id })).data;
    const task = (await as().post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Quelle', listId: list.id })).data;
    expect((await as().get(`/api/projects/${pid}/journal/source?kind=task&id=${task.id}`)).data.areaId).toBe(area.id);
    await as().patch(`/api/areas/${area.id}`, { opId: op(), expectedVersion: area.version, patch: { visibility: 'team' } });
    expect((await as(member).get(`/api/projects/${pid}/journal/source?kind=task&id=${task.id}`)).status).toBe(404);
    expect((await as().get(`/api/projects/${pid}/journal/source?kind=bad&id=${task.id}`)).status).toBe(400);
  });
  it('Export enthält alle Seiten, Datumsfilter, sichere Formatierung und echte Excel-Strings', async () => {
    const other = (await as().post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Exportprüfung' })).data.id;
    const { db, schema } = await import('../src/platform/db/index.js');
    await db.insert(schema.journalEntry).values(Array.from({ length: 55 }, (_, i) => ({ id: randomUUID(), projectId: other, workspaceId: ws, title: i === 0 ? '=HYPERLINK("https://invalid")' : `Protokoll ${i}`, kind: 'update' as const, occurredOn: '2026-11-16', authorId: owner.id, body: '<script>alert(1)</script> & Text' })));
    await as().post(`/api/projects/${other}/journal`, input({ title: 'Außerhalb', occurredOn: '2025-01-01' }));
    const path = `/api/projects/${other}/journal/export?from=2026-11-01&until=2026-11-30&kind=update`;
    const html = await as().get(path + '&format=html');
    expect(html.status, JSON.stringify(html.data)).toBe(200); expect(html.data.count).toBe(55);
    expect(html.data.html).toContain('Protokoll 54'); expect(html.data.html).not.toContain('Außerhalb');
    expect(html.data.html).not.toContain('<script>'); expect(html.data.html).toContain('&lt;script&gt;');
    const csv = await app.request(path + '&format=csv', { headers: { cookie: owner.cookie } });
    expect(csv.status).toBe(200); expect(await csv.text()).toContain("'=HYPERLINK");
    const xlsx = await app.request(path + '&format=xlsx', { headers: { cookie: owner.cookie } });
    expect(xlsx.status).toBe(200); expect(xlsx.headers.get('content-type')).toContain('spreadsheetml');
    const { unzipSync, strFromU8 } = await import('fflate');
    const zip = unzipSync(new Uint8Array(await xlsx.arrayBuffer()));
    const sheet = strFromU8(zip['xl/worksheets/sheet1.xml']!);
    expect(sheet.match(/<row /g)).toHaveLength(56); expect(sheet).toContain('state="frozen"'); expect(sheet).toContain('autoFilter');
    expect(sheet).not.toContain('<f>'); expect(sheet).toContain('=HYPERLINK'); expect(sheet).toContain('hyperlink ref="J2"');
    expect((await as().get(path + '&format=invalid')).status).toBe(400);
    expect((await as().get(`/api/projects/${other}/journal/export?from=2026-12-01&until=2026-01-01`)).status).toBe(400);
    expect((await as().get(`/api/projects/${other}/journal?from=2026-02-31`)).status).toBe(400);
  });
  it('Export und Karten verbergen fremde Bereiche und verborgene Verknüpfungsziele', async () => {
    const area = (await as().post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Exportgeheimnis' })).data;
    await as().patch(`/api/areas/${area.id}`, { opId: op(), expectedVersion: area.version, patch: { visibility: 'team' } });
    const list = (await as().post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Geheimliste', areaId: area.id })).data;
    const task = (await as().post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Verborgene Quelle', listId: list.id })).data;
    await as().post(`/api/projects/${pid}/journal`, input({ title: 'Verborgener Eintrag', areaId: area.id }));
    await as().post(`/api/projects/${pid}/journal`, input({ title: 'Öffentliches Ergebnis', source: { kind: 'task', id: task.id } }));
    const entries = (await as(member).get(`/api/projects/${pid}/journal?q=Öffentliches`)).data.items;
    expect(entries[0].links).toEqual([]);
    const exported = await as(member).get(`/api/projects/${pid}/journal/export?format=html`);
    expect(exported.status).toBe(200); expect(exported.data.html).toContain('Öffentliches Ergebnis');
    expect(exported.data.html).not.toContain('Verborgene Quelle'); expect(exported.data.html).not.toContain('Verborgener Eintrag');
    expect((await as().get(`/api/projects/${pid}/journal?q=Öffentliches`)).data.items[0].links).toEqual(expect.arrayContaining([expect.objectContaining({ id: task.id })]));
  });

});
