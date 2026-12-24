import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Projektinsel W08: Datei als Arbeitsplatz – Rückmeldungen an einer Fassung (bleiben bei neuer Fassung offen),
 * Antworten, klären, „Als Aufgabe“ (verknüpft), Rechte (Gäste, Verfasser, Leitung), Zähler und „neu“ in der Ablage.
 */
dbDescribe('Datei als Arbeitsplatz (W08)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let gina: User;
  let pid: string;
  let fid: string;
  let v1: string;
  let admin: string;
  const as = (u: User) => client(app, u.cookie);
  const put = async (u: User, url: string, name: string, body: string) =>
    app.request(url, { method: 'POST', headers: { cookie: u.cookie, origin: 'http://localhost:3999', 'x-werft-upload': '1', 'content-type': 'text/plain', 'x-file-name': name }, body: new Uint8Array(Buffer.from(body)) });
  const fileOf = async (u: User) => (await as(u).get(`/api/files/${fid}`)).data;
  const comment = (u: User, body: Record<string, unknown>) => as(u).post(`/api/files/${fid}/comments`, { opId: op(), id: randomUUID(), ...body });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    const p = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Agentur' })).data;
    pid = p.id;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['files'] } });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    fid = (await (await put(ana, `/api/projects/${pid}/files?opId=${op()}`, 'Entwurf.txt', 'eins')).json()).file.id;
    v1 = (await as(ana).get(`/api/files/${fid}/versions`)).data.items[0].id;
    const g = (await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'gina@kunde.test', access: 'comment', wholeProject: true, areaIds: [] })).data;
    const acc = await client(app).post(`/api/invitations/${g.acceptUrl.split('/').pop()}/accept`, { name: 'Gina Kundin', password: 'geheim-1234' });
    const cookie = cookieFrom(acc.res);
    gina = { cookie, id: (await client(app, cookie).get('/api/me')).data.user.id };
  });

  it('Rückmeldung bindet sich an die Fassung; neue Fassung lässt sie offen; Antworten gehören dazu', async () => {
    const c = await comment(gina, { body: 'Logo bitte größer', anchor: { page: 1, x: 0.5, y: 0.2 } });
    expect(c.status).toBe(201);
    expect(c.data).toMatchObject({ versionNumber: 1, versionId: v1, state: 'open', anchor: { page: 1 } });
    expect((await fileOf(ana)).openComments).toBe(1);
    const up = await put(ana, `/api/projects/${pid}/files?same=version&opId=${op()}`, 'Entwurf.txt', 'zwei');
    expect(up.status, await up.clone().text()).toBe(201);
    // Hinweis an die Person, die die Fassung abgelegt hat – mit Datei-Bezug
    const inbox = (await as(ana).get('/api/notifications')).data;
    expect(JSON.stringify(inbox)).toContain(fid);
    const reply = await comment(ana, { body: 'Ist in Fassung 2 drin', parentId: c.data.id });
    expect(JSON.stringify((await as(gina).get('/api/notifications')).data)).toContain('reply');
    expect(reply.data).toMatchObject({ versionNumber: 1, parentId: c.data.id });
    // Antwort auf Antwort geht nicht
    expect((await comment(ben, { body: 'x', parentId: reply.data.id })).status).toBe(422);
    const items = (await as(ben).get(`/api/files/${fid}/comments`)).data.items;
    expect(items.map((x: { body: string }) => x.body)).toEqual(['Logo bitte größer', 'Ist in Fassung 2 drin']);
    const f = await fileOf(ana);
    expect(f.openComments).toBe(1);
    // Neue Rückmeldung ohne Angabe: aktuelle Fassung
    const c2 = await comment(ben, { body: 'Farbe passt' });
    expect(c2.data.versionNumber).toBe(2);
  });

  it('Klären: Gast mit „Kommentieren“ nur eigene; Mitglied jede; Text ändert nur die Verfasserin', async () => {
    const items = (await as(ana).get(`/api/files/${fid}/comments`)).data.items as { id: string; body: string; version: number; authorId: string }[];
    const own = items.find((x) => x.authorId === gina.id)!;
    const bens = items.find((x) => x.body === 'Farbe passt')!;
    expect((await as(gina).patch(`/api/files/${fid}/comments/${bens.id}`, { opId: op(), expectedVersion: bens.version, patch: { state: 'resolved' } })).status).toBe(403);
    expect((await as(ana).patch(`/api/files/${fid}/comments/${bens.id}`, { opId: op(), expectedVersion: bens.version, patch: { body: 'anders' } })).status).toBe(403);
    const r = await as(gina).patch(`/api/files/${fid}/comments/${own.id}`, { opId: op(), expectedVersion: own.version, patch: { state: 'resolved' } });
    expect(r.data).toMatchObject({ state: 'resolved', resolvedBy: gina.id });
    // veraltete Version = Konflikt
    expect((await as(ana).patch(`/api/files/${fid}/comments/${own.id}`, { opId: op(), expectedVersion: own.version, patch: { state: 'open' } })).status).toBe(409);
    const b = await as(ana).patch(`/api/files/${fid}/comments/${bens.id}`, { opId: op(), expectedVersion: bens.version, patch: { state: 'resolved' } });
    expect(b.status).toBe(200);
    expect((await fileOf(ana)).openComments).toBe(0);
  });

  it('„Als Aufgabe“: Aufgabe mit Rückverweis, Datei verknüpft, nur einmal; Gast mit „Kommentieren“ darf nicht', async () => {
    const c = await comment(gina, { body: 'Impressum fehlt' });
    expect((await as(gina).post(`/api/files/${fid}/comments/${c.data.id}/task`, { opId: op(), title: 'Impressum' })).status).toBe(403);
    const r = await as(ben).post(`/api/files/${fid}/comments/${c.data.id}/task`, { opId: op(), title: 'Impressum ergänzen' });
    expect(r.status).toBe(201);
    expect(r.data.comment.task).toMatchObject({ title: 'Impressum ergänzen', done: false });
    const t = (await as(ana).get(`/api/tasks/${r.data.task.id}`)).data;
    expect(t.description).toContain('Impressum fehlt');
    const links = (await as(ana).get(`/api/files/${fid}`)).data;
    expect(JSON.stringify(links)).toContain(r.data.task.id);
    expect((await as(ben).post(`/api/files/${fid}/comments/${c.data.id}/task`, { opId: op(), title: 'nochmal' })).status).toBe(422);
  });

  it('Löschen: Verfasserin oder Leitung; Wurzel mit Antworten bleibt als Platzhalter; Gäste nie', async () => {
    const root = await comment(ben, { body: 'Weg damit' });
    await comment(ana, { body: 'Antwort', parentId: root.data.id });
    expect((await as(gina).del(`/api/files/${fid}/comments/${root.data.id}`, { opId: op() })).status).toBe(403);
    expect((await as(ben).del(`/api/files/${fid}/comments/${root.data.id}`, { opId: op() })).status).toBe(200);
    const items = (await as(ana).get(`/api/files/${fid}/comments`)).data.items as { id: string; deleted: boolean; body: string }[];
    const ph = items.find((x) => x.id === root.data.id)!;
    expect(ph).toMatchObject({ deleted: true, body: '' });
    const lone = await comment(ben, { body: 'Allein' });
    await as(ana).del(`/api/files/${fid}/comments/${lone.data.id}`, { opId: op() });
    expect(JSON.stringify((await as(ana).get(`/api/files/${fid}/comments`)).data)).not.toContain('Allein');
  });

  it('„neu“ je Person: fremde Rückmeldung seit dem letzten Öffnen; Öffnen setzt zurück', async () => {
    expect((await as(gina).put(`/api/files/${fid}/seen`, {})).status).toBe(204);
    expect((await fileOf(gina)).unread).toBe(false);
    await comment(ben, { body: 'Noch ein Punkt' });
    expect((await fileOf(gina)).unread).toBe(true);
    const listing = (await as(gina).get(`/api/projects/${pid}/files`)).data.files;
    expect(listing[0].unread).toBe(true);
    await as(gina).put(`/api/files/${fid}/seen`, {});
    expect((await fileOf(gina)).unread).toBe(false);
    // eigene Rückmeldung macht nichts „neu“
    await as(ben).put(`/api/files/${fid}/seen`, {});
    await comment(ben, { body: 'Selbst' });
    expect((await fileOf(ben)).unread).toBe(false);
  });

  it('Abnahme-Stand der Datei in der Ablage', async () => {
    expect((await fileOf(ana)).approval).toBeNull();
    await as(ana).post(`/api/projects/${pid}/approvals`, { opId: op(), id: randomUUID(), kind: 'file', targetId: fid, approverId: gina.id });
    expect((await fileOf(ana)).approval).toMatchObject({ state: 'pending', versionNumber: 2 });
  });

  it('fremde Person sieht weder Datei noch Rückmeldungen (404)', async () => {
    const carl = await inviteNewUser(app, admin, ws, 'carl@werft.test');
    expect((await as(carl).get(`/api/files/${fid}/comments`)).status).toBe(404);
    expect((await comment(carl, { body: 'x' })).status).toBe(404);
  });

  it('ADR 0094: Markierung als Punkt oder Rahmen; ungültige abgelehnt; Antworten ohne eigene Markierung', async () => {
    const box = await comment(gina, { body: 'Diesen Absatz kürzen', anchor: { page: 2, x: 0.1, y: 0.3, w: 0.5, h: 0.2 } });
    expect(box.status).toBe(201);
    expect(box.data.anchor).toEqual({ page: 2, x: 0.1, y: 0.3, w: 0.5, h: 0.2 });
    expect((await comment(gina, { body: 'x', anchor: { x: 0.9, y: 0.1, w: 0.5, h: 0.1 } })).status).toBe(400);
    expect((await comment(gina, { body: 'x', anchor: { x: 0.2, y: 0.1, w: 0.5 } })).status).toBe(400);
    expect((await comment(gina, { body: 'x', anchor: { x: 0.2, y: 0.1, farbe: 'rot' } })).status).toBe(400);
    const r = await comment(ana, { body: 'gekürzt', parentId: box.data.id, anchor: { x: 0.5, y: 0.5 } });
    expect(r.status).toBe(201);
    expect(r.data.anchor).toBeNull();
  });
});
