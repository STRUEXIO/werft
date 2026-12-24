import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Projektinsel Etappe E – Szenarien S6 (ganze Insel für Gäste: drei Stufen, neue Inhalte, geschützte Bereiche,
 * Direktlinks, Suche, Aktivität, nächste Schritte) und S7 (Zugriff beenden: Link, Gastzugang mit offener Sitzung und
 * Download, Einladung zurückziehen, Notfallsperre; Auditdaten ohne Tokens).
 */
dbDescribe('Szenarien S6/S7 der Projektinsel', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  const g: Record<'view' | 'comment' | 'edit', User> = {} as never;
  let pid: string;
  let listId: string;
  let teamArea: string;
  let secretTask: string;
  let secretPage: string;
  let fid: string;
  const today = new Date().toISOString().slice(0, 10);
  const as = (u: User) => client(app, u.cookie);
  const accept = async (url: string, name: string) => {
    const acc = await client(app).post(`/api/invitations/${url.split('/').pop()}/accept`, { name, password: 'geheim-1234' });
    const cookie = cookieFrom(acc.res);
    return { cookie, id: (await client(app, cookie).get('/api/me')).data.user.id } as User;
  };
  const upload = async (u: User, name: string, body: string, folder?: string) =>
    app.request(`/api/projects/${pid}/files?opId=${op()}${folder ? `&folder=${folder}` : ''}`, {
      method: 'POST',
      headers: { cookie: u.cookie, origin: 'http://localhost:3999', 'x-werft-upload': '1', 'content-type': 'text/plain', 'x-file-name': name },
      body: new Uint8Array(Buffer.from(body)),
    });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    const p = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe' })).data;
    pid = p.id;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['docs', 'files', 'talk', 'overview'] } });
    listId = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists[0].id;
    const a = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Intern' })).data;
    teamArea = a.id;
    await as(ana).patch(`/api/areas/${a.id}`, { opId: op(), expectedVersion: a.version, patch: { visibility: 'team' } });
    const lt = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Kalkulation', areaId: teamArea })).data.id;
    secretTask = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Geheime Marge', listId: lt })).data.id;
    secretPage = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Geheimes Angebot', areaId: teamArea })).data.id;
    fid = (await (await upload(ana, 'Standplan.txt', 'eins')).json()).file.id;
    for (const level of ['view', 'comment', 'edit'] as const) {
      const inv = (await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: `${level}@kunde.test`, access: level, wholeProject: true, areaIds: [] })).data;
      g[level] = await accept(inv.acceptUrl, `Gast ${level}`);
    }
  });

  it('S6: neue projektweite Inhalte erscheinen für alle drei Stufen; Team-Bereich bleibt verborgen (Direktlink, Suche, Aktivität, Schritte)', async () => {
    const page = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Standkonzept neu' })).data.id;
    const task = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Standaufbau planen', listId })).data.id;
    for (const level of ['view', 'comment', 'edit'] as const) {
      const u = g[level];
      expect((await as(u).get(`/api/pages/${page}`)).status, level).toBe(200);
      expect((await as(u).get(`/api/tasks/${task}`)).status, level).toBe(200);
      expect((await as(u).get(`/api/tasks/${secretTask}`)).status, level).toBe(404);
      expect((await as(u).get(`/api/pages/${secretPage}`)).status, level).toBe(404);
      const found = JSON.stringify((await as(u).get(`/api/search?q=Geheim&project=${pid}`)).data);
      expect(found, level).not.toContain('Geheim');
      const activity = JSON.stringify((await as(u).get(`/api/projects/${pid}/activity`)).data);
      expect(activity, level).not.toContain('Geheim');
      const steps = JSON.stringify((await as(u).get(`/api/projects/${pid}/next-steps?today=${today}`)).data);
      expect(steps, level).not.toContain('Geheim');
      const links = JSON.stringify((await as(u).get(`/api/projects/${pid}/links?kind=task&id=${task}`)).data);
      expect(links, level).not.toContain('Geheim');
    }
  });

  it('S6: Stufen – Ansehen kommentiert nicht; Kommentieren legt keine Aufgaben an; Bearbeiten legt an, löscht/verknüpft/verwaltet aber nicht', async () => {
    const comment = (u: User) => as(u).post(`/api/files/${fid}/comments`, { opId: op(), id: randomUUID(), body: 'Passt so.' });
    const createTask = (u: User) => as(u).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Vom Gast', listId });
    expect((await comment(g.view)).status).toBe(403);
    expect((await createTask(g.view)).status).toBe(403);
    const c = await comment(g.comment);
    expect(c.status).toBe(201);
    expect((await createTask(g.comment)).status).toBe(403);
    expect((await as(g.comment).post(`/api/files/${fid}/comments/${c.data.id}/task`, { opId: op(), title: 'x' })).status).toBe(403);
    expect((await createTask(g.edit)).status).toBe(201);
    const fromComment = await as(g.edit).post(`/api/files/${fid}/comments/${c.data.id}/task`, { opId: op(), title: 'Aus Rückmeldung' });
    expect(fromComment.status).toBe(201);
    // nie: löschen, verknüpfen, Personen verwalten, Sperren
    expect((await as(g.edit).del(`/api/files/${fid}/comments/${c.data.id}`, { opId: op() })).status).toBe(403);
    expect((await as(g.edit).put(`/api/projects/${pid}/links`, { opId: op(), from: { kind: 'task', id: fromComment.data.task.id }, to: { kind: 'file', id: fid }, on: true })).status).toBe(403);
    expect([403, 404]).toContain((await as(g.edit).get(`/api/projects/${pid}/guests`)).status);
    expect([403, 404]).toContain((await as(g.edit).post(`/api/projects/${pid}/external-lock`, { opId: op(), reason: 'Test' })).status);
    expect((await as(g.edit).get('/api/external-access')).data.items).toHaveLength(0);
  });

  it('S7: Link widerrufen; Einladung zurückziehen; Gastzugang beenden – offene Sitzung und Download enden; Audit ohne Tokens', async () => {
    const share = (await as(ana).post(`/api/projects/${pid}/shares`, { opId: op(), kind: 'file', targetId: fid })).data;
    const token = String(share.url ?? share.token).split('/').pop()!;
    expect((await client(app).get(`/api/s/${token}`)).status).toBe(200);
    const pending = (await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'spaet@kunde.test', access: 'view', wholeProject: true, areaIds: [] })).data;
    const list = (await as(ana).get('/api/external-access')).data.items as { id: string; type: string; email: string | null; project: { id: string } | null }[];
    const audit = JSON.stringify(list);
    expect(audit).not.toContain(token);
    expect(audit).not.toContain(String(pending.acceptUrl).split('/').pop());
    const linkItem = list.find((x) => x.type === 'link' && x.project?.id === pid)!;
    const invItem = list.find((x) => x.type === 'invitation' && x.email === 'spaet@kunde.test')!;
    const guestItem = list.find((x) => x.type === 'guest' && x.email === 'comment@kunde.test')!;
    expect((await as(ana).post('/api/external-access/revoke', { opId: op(), id: linkItem.id })).status).toBe(200);
    expect((await client(app).get(`/api/s/${token}`)).status).not.toBe(200);
    expect((await as(ana).post('/api/external-access/revoke', { opId: op(), id: invItem.id })).status).toBe(200);
    const late = await client(app).post(`/api/invitations/${String(pending.acceptUrl).split('/').pop()}/accept`, { name: 'Spät', password: 'geheim-1234' });
    expect(late.status).toBeGreaterThanOrEqual(400);
    // offene Sitzung des Gastes „Kommentieren“: vorher Zugriff, nach dem Beenden nichts mehr – auch kein Download
    expect((await app.request(`/api/files/${fid}/download`, { headers: { cookie: g.comment.cookie } })).status).toBe(200);
    expect((await as(ana).post('/api/external-access/revoke', { opId: op(), id: guestItem.id })).status).toBe(200);
    expect((await as(g.comment).get(`/api/projects/${pid}`)).status).toBe(404);
    expect((await app.request(`/api/files/${fid}/download`, { headers: { cookie: g.comment.cookie } })).status).toBe(404);
    expect((await as(g.comment).get(`/api/projects/${pid}/next-steps?today=${today}`)).status).toBe(404);
    expect((await as(g.comment).post(`/api/files/${fid}/comments`, { opId: op(), id: randomUUID(), body: 'noch da?' })).status).toBe(404);
  });

  it('S7: Notfallsperre wirkt auf offene Sitzungen aller Gäste und auf Downloads; Entsperren stellt nur Ruhendes wieder her', async () => {
    expect((await as(g.edit).get(`/api/projects/${pid}`)).status).toBe(200);
    expect((await as(ana).post(`/api/projects/${pid}/external-lock`, { opId: op(), reason: 'Verdacht auf Weitergabe' })).status).toBe(200);
    for (const u of [g.view, g.edit]) {
      expect((await as(u).get(`/api/projects/${pid}`)).status).toBe(404);
      expect((await app.request(`/api/files/${fid}/download`, { headers: { cookie: u.cookie } })).status).toBe(404);
    }
    // Team arbeitet weiter
    expect((await as(ana).get(`/api/projects/${pid}/next-steps?today=${today}`)).status).toBe(200);
    expect((await as(ana).del(`/api/projects/${pid}/external-lock`, { opId: op() })).status).toBe(200);
    expect((await as(g.edit).get(`/api/projects/${pid}`)).status).toBe(200);
    // ausdrücklich beendeter Zugang bleibt beendet
    expect((await as(g.comment).get(`/api/projects/${pid}`)).status).toBe(404);
  });
});
