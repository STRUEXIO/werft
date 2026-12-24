import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * ADR 0370: due time and CalDAV accesses. A CalDAV access is a personal account for task apps: projects as lists,
 * optional „Mein Tag“, acts as the person through the normal routes, reaches nothing but task routes, own policy.
 */
dbDescribe('CalDAV-Zugänge und Fälligkeitsuhrzeit (ADR 0370)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: string;
  let ws: string;
  let ana: User;
  let ben: User;
  let messe: string;
  let geheim: string;
  let secret: string;
  let accessId: string;
  const as = (u: User | string) => client(app, typeof u === 'string' ? u : u.cookie);
  const basic = (pw: string) => `Basic ${Buffer.from(`ana@werft.test:${pw}`).toString('base64')}`;
  const dav = async (method: string, path: string, body?: string, headers: Record<string, string> = {}, pw = secret) => {
    const r = await app.request(path, { method, headers: { authorization: basic(pw), ...(body ? { 'content-type': method === 'PUT' ? 'text/calendar' : 'application/xml' } : {}), ...headers }, body });
    return { status: r.status, text: await r.text(), headers: r.headers };
  };
  const hrefs = (xml: string) => [...xml.matchAll(/<d:href>([^<]+)<\/d:href>/g)].map((m) => m[1]!);
  const create = async (u: User, body: Record<string, unknown>) => as(u).post('/api/me/caldav', { opId: op(), id: randomUUID(), workspaceId: ws, name: 'iPhone', scope: 'write', expiresInDays: null, projectIds: [], settings: { myDay: 'selected', tasks: 'mine', onlyDue: false, doneDays: 1, description: true, defaultProjectId: null }, ...body });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    messe = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe' })).data.id;
    geheim = (await as(ben).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Geheim' })).data.id;
    await as(ana).post(`/api/projects/${messe}/members`, { opId: op(), userId: ben.id });
  });

  it('Fälligkeit mit Uhrzeit: nur mit Datum, Löschen des Datums löscht die Uhrzeit', async () => {
    const t = (await as(ana).post(`/api/projects/${messe}/tasks`, { opId: op(), title: 'Stand aufbauen', dueDate: '2026-12-22', dueTime: '14:30' })).data;
    expect(t.dueTime).toBe('14:30');
    const bad = await as(ana).post(`/api/projects/${messe}/tasks`, { opId: op(), title: 'x', dueTime: '25:00' });
    expect(bad.status).toBe(400);
    const noDate = (await as(ana).post(`/api/projects/${messe}/tasks`, { opId: op(), title: 'Ohne Datum', dueTime: '09:00' })).data;
    expect(noDate.dueTime).toBeNull();
    const refused = await as(ana).patch(`/api/tasks/${noDate.id}`, { opId: op(), expectedVersion: noDate.version, patch: { dueTime: '09:00' } });
    expect(refused.status).toBe(422);
    const cleared = (await as(ana).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { dueDate: null } })).data;
    expect(cleared.dueTime).toBeNull();
    const again = (await as(ana).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: cleared.version, patch: { dueDate: '2026-12-23', dueTime: '08:00' } })).data;
    expect([again.dueDate, again.dueTime]).toEqual(['2026-12-23', '08:00']);
  });

  it('legt Zugänge nur für eigene Projekte der Arbeitsgruppe an; Passwort nur einmal', async () => {
    expect((await create(ana, { projectIds: [geheim] })).status).toBe(422);
    expect((await create(ana, { projectIds: [messe], settings: { myDay: 'selected', tasks: 'mine', onlyDue: false, doneDays: 1, description: true, defaultProjectId: geheim } })).status).toBe(422);
    const r = await create(ana, { projectIds: [messe], settings: { myDay: 'selected', tasks: 'open', onlyDue: false, doneDays: 1, description: true, defaultProjectId: messe } });
    expect(r.status).toBe(201);
    expect(r.data.secret).toMatch(/^wcal_/);
    expect(r.data.server).toMatch(/\/dav\/$/);
    secret = r.data.secret;
    accessId = r.data.access.id;
    const list = (await as(ana).get('/api/me/caldav')).data.items;
    expect(list).toHaveLength(1);
    expect(list[0].projectIds).toEqual([messe]);
    expect(JSON.stringify(list)).not.toContain(secret);
  });

  it('das Passwort erreicht nur Aufgabenwege und nur die eigene Arbeitsgruppe', async () => {
    const api = (path: string, method = 'GET') => app.request(path, { method, headers: { authorization: `Bearer ${secret}` } });
    expect((await api('/api/me/day')).status).toBe(200);
    expect((await api(`/api/projects/${messe}/tasks`)).status).toBe(200);
    expect((await api('/api/me/tokens')).status).toBe(403);
    expect((await api('/api/me/caldav')).status).toBe(403);
    expect((await api(`/api/projects/${messe}/files`)).status).toBe(403);
    expect((await api(`/api/workspaces/${ws}/projects`)).status).toBe(403);
    expect((await api('/api/me/day', 'POST')).status).toBe(403);
  });

  it('ADR 0374: über die API nur die gewählten Projekte, auch in Mein Tag', async () => {
    const intern = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Intern' })).data.id;
    const t = (await as(ana).post(`/api/projects/${intern}/tasks`, { opId: op(), title: 'Nur im Browser', assigneeIds: [ana.id] })).data;
    const api = (path: string) => app.request(path, { headers: { authorization: `Bearer ${secret}` } });
    expect((await api(`/api/projects/${intern}/tasks`)).status).toBe(404);
    expect((await api(`/api/projects/${intern}/snapshot`)).status).toBe(404);
    expect((await api(`/api/tasks/${t.id}`)).status).toBe(404);
    expect((await api(`/api/projects/${messe}/tasks`)).status).toBe(200);
    const day = await (await api('/api/me/day')).text();
    expect(day).not.toContain('Nur im Browser');
    expect(JSON.stringify((await as(ana).get('/api/me/day')).data)).toContain('Nur im Browser');
    await as(ana).post(`/api/projects/${intern}/archive`, { opId: op() });
  });

  it('Erkennung, Listen und Aufgaben wie in einem CalDAV-Programm', async () => {
    expect((await dav('PROPFIND', '/dav/', undefined, {}, 'wcal_falsch')).status).toBe(401);
    const wk = await app.request('/.well-known/caldav', { method: 'PROPFIND' });
    expect(wk.status).toBe(301);
    const root = await dav('PROPFIND', '/dav/', '<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>', { depth: '0' });
    expect(root.status).toBe(207);
    expect(root.text).toContain(`/dav/principals/${accessId}/`);
    const principal = await dav('PROPFIND', `/dav/principals/${accessId}/`, '<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/></d:prop></d:propfind>', { depth: '0' });
    expect(principal.text).toContain(`/dav/calendars/${accessId}/`);
    const home = await dav('PROPFIND', `/dav/calendars/${accessId}/`, '<d:propfind xmlns:d="DAV:" xmlns:cs="http://calendarserver.org/ns/"><d:prop><d:displayname/><d:resourcetype/><cs:getctag/><d:sync-token/></d:prop></d:propfind>', { depth: '1' });
    expect(home.text).toContain('<d:displayname>Mein Tag</d:displayname>');
    expect(home.text).toContain('<d:displayname>Messe</d:displayname>');
    expect(home.text).not.toContain('Geheim');
    const coll = `/dav/calendars/${accessId}/p-${messe}/`;
    const items = await dav('PROPFIND', coll, '<d:propfind xmlns:d="DAV:"><d:prop><d:getetag/></d:prop></d:propfind>', { depth: '1' });
    const ics = hrefs(items.text).filter((h) => h.endsWith('.ics'));
    expect(ics.length).toBe(2);
    const query = await dav('REPORT', coll, '<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VTODO"/></c:comp-filter></c:filter></c:calendar-query>');
    expect(query.text).toContain('SUMMARY:Stand aufbauen');
    // 08:00 Europe/Berlin = 07:00 UTC; alarm at the due time
    expect(query.text).toContain('DUE:20261223T070000Z');
    expect(query.text).toContain('TRIGGER;VALUE=DATE-TIME:20261223T070000Z');
    expect(query.text).toContain('SUMMARY:Ohne Datum');
    const events = await dav('REPORT', coll, '<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"/></c:comp-filter></c:filter></c:calendar-query>');
    expect(hrefs(events.text)).toHaveLength(0);
    const one = await dav('GET', ics[0]!);
    expect(one.status).toBe(200);
    expect(one.headers.get('etag')).toBeTruthy();
    expect(one.text).toContain('BEGIN:VTODO');
  });

  it('Mein Tag zeigt nur Zugewiesenes aus den gewählten Projekten', async () => {
    const mine = (await as(ana).post(`/api/projects/${messe}/tasks`, { opId: op(), title: 'Prospekte drucken', assigneeIds: [ana.id] })).data;
    await as(ben).post(`/api/projects/${geheim}/tasks`, { opId: op(), title: 'Nicht sichtbar', assigneeIds: [ben.id] });
    const r = await dav('REPORT', `/dav/calendars/${accessId}/myday/`, '<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-data/></d:prop></c:calendar-query>');
    expect(r.text).toContain('SUMMARY:Prospekte drucken');
    expect(r.text).toContain(`-myday@`);
    expect(r.text).toContain('CATEGORIES:Messe');
    expect(r.text).not.toContain('Stand aufbauen');
    expect(mine.id).toBeTruthy();
  });

  it('sync-collection liefert nur Änderungen und Entferntes', async () => {
    const coll = `/dav/calendars/${accessId}/p-${messe}/`;
    const body = (token: string) => `<d:sync-collection xmlns:d="DAV:"><d:sync-token>${token}</d:sync-token><d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>`;
    const first = await dav('REPORT', coll, body(''));
    const token = /<d:sync-token>([^<]+)<\/d:sync-token>/.exec(first.text)![1]!;
    expect(hrefs(first.text).length).toBe(3);
    const same = await dav('REPORT', coll, body(token));
    expect(hrefs(same.text)).toHaveLength(0);
    const t = (await as(ana).post(`/api/projects/${messe}/tasks`, { opId: op(), title: 'Neu in Werft' })).data;
    const next = await dav('REPORT', coll, body(token));
    expect(hrefs(next.text)).toEqual([`${coll}${t.id}.ics`]);
    const token2 = /<d:sync-token>([^<]+)<\/d:sync-token>/.exec(next.text)![1]!;
    await as(ana).del(`/api/tasks/${t.id}`, { opId: op() });
    const after = await dav('REPORT', coll, body(token2));
    expect(after.text).toContain(`${t.id}.ics</d:href><d:status>HTTP/1.1 404 Not Found`);
    expect((await dav('REPORT', coll, body('http://localhost:3999/dav/sync/00000000-0000-4000-8000-000000000000'))).status).toBe(403);
  });

  it('abhaken, bearbeiten, Konflikt, neu anlegen und löschen (= archivieren) vom Gerät aus', async () => {
    const coll = `/dav/calendars/${accessId}/p-${messe}/`;
    const all = (await as(ana).get(`/api/projects/${messe}/tasks`)).data.items as { id: string; title: string }[];
    const stand = all.find((x) => x.title === 'Stand aufbauen')!;
    const href = `${coll}${stand.id}.ics`;
    const got = await dav('GET', href);
    const etag = got.headers.get('etag')!;
    const edited = got.text.replace('SUMMARY:Stand aufbauen', 'SUMMARY:Stand aufbauen und schmücken').replace('STATUS:NEEDS-ACTION', 'STATUS:COMPLETED').replace('DUE:20261223T070000Z', 'DUE;TZID=Europe/Berlin:20261224T100000');
    const put = await dav('PUT', href, edited, { 'if-match': etag });
    expect(put.status).toBe(204);
    const t = (await as(ana).get(`/api/tasks/${stand.id}`)).data;
    expect(t.title).toBe('Stand aufbauen und schmücken');
    expect(t.completedAt).toBeTruthy();
    expect([t.dueDate, t.dueTime]).toEqual(['2026-12-24', '10:00']);
    // the old ETag no longer fits
    expect((await dav('PUT', href, edited, { 'if-match': etag })).status).toBe(412);
    // new in the app: Werft task, assigned to me, under the name and UID the app chose
    const fresh = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VTODO', 'UID:APPLE-1234', 'SUMMARY:Kaffee bestellen', 'DUE;VALUE=DATE:20261228', 'PRIORITY:1', 'DESCRIPTION:Für 40 Personen', 'END:VTODO', 'END:VCALENDAR'].join('\r\n');
    const created = await dav('PUT', `${coll}APPLE-1234.ics`, fresh, { 'if-none-match': '*' });
    expect(created.status).toBe(201);
    const back = await dav('GET', `${coll}APPLE-1234.ics`);
    expect(back.text).toContain('UID:APPLE-1234');
    const task = ((await as(ana).get(`/api/projects/${messe}/tasks`)).data.items as { id: string; title: string; assigneeIds: string[]; priority: number; description: string; dueDate: string }[]).find((x) => x.title === 'Kaffee bestellen')!;
    expect(task).toMatchObject({ assigneeIds: [ana.id], priority: 1, description: 'Für 40 Personen', dueDate: '2026-12-28' });
    // ADR 0372: the assignee line goes out with the task and does not come back into the description
    const shown = await dav('GET', `${coll}APPLE-1234.ics`);
    expect(shown.text.replace(/\r\n[ \t]/g, '')).toContain('👤 ');
    expect((await dav('PUT', `${coll}APPLE-1234.ics`, shown.text, { 'if-match': shown.headers.get('etag')! })).status).toBe(204);
    expect((await as(ana).get(`/api/tasks/${task.id}`)).data.description).toBe('Für 40 Personen');
    const del = await dav('DELETE', `${coll}APPLE-1234.ics`);
    expect(del.status).toBe(204);
    expect((await dav('GET', `${coll}APPLE-1234.ics`)).status).toBe(404);
  });

  it('nur-lesen, entzogener Zugriff, Richtlinie und Widerruf', async () => {
    const ro = (await create(ana, { name: 'Home Assistant', scope: 'read', projectIds: [messe] })).data;
    const coll = `/dav/calendars/${ro.access.id}/p-${messe}/`;
    const any = hrefs((await dav('PROPFIND', coll, undefined, { depth: '1' }, ro.secret)).text).find((h) => h.endsWith('.ics'))!;
    const ics = (await dav('GET', any, undefined, {}, ro.secret)).text;
    expect((await dav('PUT', any, ics, {}, ro.secret)).status).toBe(403);
    // Ben's access to Messe: gone after he leaves the project
    const benAccess = (await create(ben, { projectIds: [messe, geheim] })).data;
    const benHome = () => dav('PROPFIND', `/dav/calendars/${benAccess.access.id}/`, undefined, { depth: '1' }, benAccess.secret);
    expect((await benHome()).text).toContain('Messe');
    const members = (await as(ana).get(`/api/projects/${messe}/snapshot`)).data.members as { userId: string; version?: number }[];
    expect(members.some((m) => m.userId === ben.id)).toBe(true);
    await as(ana).del(`/api/projects/${messe}/members/${ben.id}`, { opId: op() });
    const afterLeave = (await benHome()).text;
    expect(afterLeave).not.toContain('Messe');
    expect(afterLeave).toContain('Geheim');
    // policy off for the workspace: nothing works any more
    const p = (await as(admin).get(`/api/workspaces/${ws}/policies`)).data;
    await as(admin).put(`/api/workspaces/${ws}/policies`, { opId: op(), expectedVersion: p.version, policies: { caldav: false } });
    expect((await dav('PROPFIND', '/dav/', undefined, { depth: '0' })).status).toBe(401);
    expect((await create(ana, { projectIds: [] })).status).toBe(403);
    expect((await as(ana).get('/api/me/caldav')).data.items[0].disabled).toBe(true);
    await as(admin).put(`/api/workspaces/${ws}/policies`, { opId: op(), expectedVersion: (await as(admin).get(`/api/workspaces/${ws}/policies`)).data.version, policies: {} });
    expect((await dav('PROPFIND', '/dav/', undefined, { depth: '0' })).status).toBe(207);
    // revoke
    expect((await as(ana).post(`/api/me/caldav/${accessId}/revoke`)).status).toBe(200);
    expect((await dav('PROPFIND', '/dav/', undefined, { depth: '0' })).status).toBe(401);
  });

  it('Projekt aus dem Projekt heraus in einen Zugang aufnehmen', async () => {
    const acc = (await create(ana, { name: 'Mac', projectIds: [] })).data.access;
    const on = await as(ana).put(`/api/me/caldav/${acc.id}/projects/${messe}`, { opId: op(), on: true });
    expect(on.data.projectIds).toEqual([messe]);
    const off = await as(ana).put(`/api/me/caldav/${acc.id}/projects/${messe}`, { opId: op(), on: false });
    expect(off.data.projectIds).toEqual([]);
    expect((await as(ana).put(`/api/me/caldav/${acc.id}/projects/${geheim}`, { opId: op(), on: true })).status).toBe(422);
  });

  it('Wiederholung: vom Gerät übernommen, ins Gerät geschrieben, Abhaken erzeugt die nächste (ADR 0371)', async () => {
    const acc = (await create(ana, { name: 'Serien', projectIds: [messe] })).data;
    const coll = `/dav/calendars/${acc.access.id}/p-${messe}/`;
    const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VTODO', 'UID:APPLE-REPEAT-1', 'SUMMARY:Pflanzen gießen', 'DTSTART;VALUE=DATE:20261228', 'DUE;VALUE=DATE:20261228', 'RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO', 'END:VTODO', 'END:VCALENDAR'].join('\r\n');
    expect((await dav('PUT', `${coll}APPLE-REPEAT-1.ics`, ics, { 'if-none-match': '*' }, acc.secret)).status).toBe(201);
    const t = ((await as(ana).get(`/api/projects/${messe}/tasks`)).data.items as { id: string; title: string; repeat: unknown; startDate: string | null; version: number }[]).find((x) => x.title === 'Pflanzen gießen')!;
    expect(t.repeat).toMatchObject({ unit: 'week', interval: 1, weekdays: [1] });
    expect(t.startDate).toBeNull();
    const back = await dav('GET', `${coll}APPLE-REPEAT-1.ics`, undefined, {}, acc.secret);
    expect(back.text).toContain('RRULE:FREQ=WEEKLY;BYDAY=MO');
    expect(back.text).toContain('DTSTART;VALUE=DATE:20261228');
    // the app saves it again unchanged: no start date, rule unchanged
    expect((await dav('PUT', `${coll}APPLE-REPEAT-1.ics`, back.text, { 'if-match': back.headers.get('etag')! }, acc.secret)).status).toBe(204);
    const same = (await as(ana).get(`/api/tasks/${t.id}`)).data;
    expect([same.startDate, same.version]).toEqual([null, t.version]);
    // ticked off in the app: Werft creates the next task (next Monday) with the rule
    const now = await dav('GET', `${coll}APPLE-REPEAT-1.ics`, undefined, {}, acc.secret);
    expect((await dav('PUT', `${coll}APPLE-REPEAT-1.ics`, now.text.replace('STATUS:NEEDS-ACTION', 'STATUS:COMPLETED'), { 'if-match': now.headers.get('etag')! }, acc.secret)).status).toBe(204);
    const open = ((await as(ana).get(`/api/projects/${messe}/tasks?state=open`)).data.items as { title: string; dueDate: string; repeat: unknown }[]).filter((x) => x.title === 'Pflanzen gießen');
    expect(open).toHaveLength(1);
    expect(open[0]!.dueDate).toBe('2027-01-04');
    const list = await dav('REPORT', coll, '<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-data/></d:prop></c:calendar-query>', {}, acc.secret);
    expect(list.text).toContain('DUE;VALUE=DATE:20270104');
    // the app removes the repeat: Werft drops it too
    const nextHref = hrefs(list.text).find((h) => h.endsWith('.ics') && list.text.includes('20270104'))!;
    const items = list.text.split('</d:response>').find((r) => r.includes('20270104'))!;
    const href = /<d:href>([^<]+)<\/d:href>/.exec(items)![1]!;
    const cur = await dav('GET', href, undefined, {}, acc.secret);
    expect(nextHref).toBeTruthy();
    const noRule = cur.text.replace(/RRULE:[^\r\n]*\r\n/, '');
    expect((await dav('PUT', href, noRule, { 'if-match': cur.headers.get('etag')! }, acc.secret)).status).toBe(204);
    const last = ((await as(ana).get(`/api/projects/${messe}/tasks?state=open`)).data.items as { title: string; repeat: unknown }[]).find((x) => x.title === 'Pflanzen gießen')!;
    expect(last.repeat).toBeNull();
  });
  it('ADR 0374: „Sitzungen beenden“ widerruft API-Zugänge und CalDAV-Passwörter', async () => {
    const tok = (await as(ana).post('/api/me/tokens', { opId: op(), id: randomUUID(), name: 'Skript', scope: 'read', expiresInDays: 30 })).data.secret as string;
    const acc = (await create(ana, { projectIds: [messe] })).data;
    expect((await app.request('/api/me', { headers: { authorization: `Bearer ${tok}` } })).status).toBe(200);
    expect((await app.request('/api/me', { headers: { authorization: `Bearer ${acc.secret}` } })).status).toBe(200);
    const d = (await as(admin).get(`/api/admin/users/${ana.id}/details`)).data;
    const r = await as(admin).post(`/api/admin/users/${ana.id}/end-sessions`, { opId: op(), expectedVersion: d.updatedAt });
    expect(r.status).toBe(200);
    expect(r.data.revoked).toBeGreaterThanOrEqual(2);
    expect((await app.request('/api/me', { headers: { authorization: `Bearer ${tok}` } })).status).toBe(401);
    expect((await app.request('/api/me', { headers: { authorization: `Bearer ${acc.secret}` } })).status).toBe(401);
    expect((await dav('PROPFIND', '/dav/', undefined, { depth: '0' }, acc.secret)).status).toBe(401);
  });
});
