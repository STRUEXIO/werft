import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type A = { id: string; state: string; versionNumber: number | null; changedSince: boolean; title: string; comment: string | null; approverId: string };

/**
 * Audit 0.36 Etappe C: kleine Abnahme an Datei, Notiz und Aufgabe – feste Fassung, angefragte Person, Entscheidung mit
 * Kommentar und Zeitpunkt, Gast als Abnehmender, Rechte und „seitdem geändert“.
 */
dbDescribe('Abnahme', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let admin: string;
  let ana: User;
  let ben: User;
  let kim: User;
  let pid: string;
  let fileId: string;
  let pageId: string;
  let taskId: string;
  const as = (u: User) => client(app, u.cookie);
  const upload = (u: User, url: string, name: string, body: string) =>
    Promise.resolve(
      app.request(`${url}${url.includes('?') ? '&' : '?'}opId=${op()}`, {
        method: 'POST',
        headers: { cookie: u.cookie, origin: 'http://localhost:3999', 'content-type': 'text/plain', 'x-file-name': encodeURIComponent(name), 'x-werft-upload': '1' },
        body,
      }),
    ).then(async (r) => ({ status: r.status, data: await r.json() }));
  const list = async (u: User, kind: string, id: string) => (await as(u).get(`/api/projects/${pid}/approvals?kind=${kind}&id=${id}`)).data.items as A[];
  const ask = (u: User, kind: string, targetId: string, approverId: string, extra: object = {}) => as(u).post(`/api/projects/${pid}/approvals`, { opId: op(), id: randomUUID(), kind, targetId, approverId, ...extra });
  const inbox = async (u: User) => (await as(u).get('/api/notifications')).data.items as { kind: string; fileId: string | null; taskId: string | null; pageId: string | null; title: string }[];

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Kundenprojekt' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['overview', 'files', 'docs'] } });
    const up = await upload(ana, `/api/projects/${pid}/files`, 'Entwurf.txt', 'Fassung eins');
    fileId = up.data.file.id;
    pageId = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Konzept' })).data.id;
    taskId = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Startseite gestalten' })).data.id;
    // Kundin als Gast, nur für die Aufgabe
    const g = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'kim@kunde.test', access: 'view', wholeProject: false, taskIds: [taskId] });
    const acc = await client(app).post(`/api/invitations/${g.data.acceptUrl.split('/').pop()}/accept`, { name: 'Kim Kundin', password: 'geheim-1234' });
    const cookie = cookieFrom(acc.res);
    kim = { cookie, id: (await client(app, cookie).get('/api/me')).data.user.id };
  });

  it('Datei: feste Fassung, Hinweis an die angefragte Person, Abnehmen mit Zeitpunkt', async () => {
    const r = await ask(ana, 'file', fileId, ben.id, { message: 'Bitte bis Freitag', dueDate: '2026-11-06' });
    expect(r.status).toBe(201);
    expect(r.data).toMatchObject({ kind: 'file', title: 'Entwurf.txt', versionNumber: 1, state: 'pending', approverId: ben.id, requestedBy: ana.id, message: 'Bitte bis Freitag', dueDate: '2026-11-06', changedSince: false });
    expect((await ask(ana, 'file', fileId, ben.id)).status).toBe(422); // schon offen
    expect((await ask(ana, 'file', fileId, ana.id)).status).toBe(422); // nicht sich selbst
    expect((await inbox(ben)).find((n) => n.kind === 'approval')).toMatchObject({ fileId, title: 'Entwurf.txt' });
    // Übersicht: offen
    const o = (await as(ana).get(`/api/projects/${pid}/overview?today=2026-10-27`)).data;
    expect(o.attention).toMatchObject({ approvals: 1, approvalItems: [{ id: r.data.id, kind: 'file', title: 'Entwurf.txt', approverId: ben.id }] });
    // nur die angefragte Person entscheidet, genau einmal
    expect((await as(ana).post(`/api/approvals/${r.data.id}/decide`, { opId: op(), decision: 'approved' })).status).toBe(403);
    expect((await as(ben).post(`/api/approvals/${r.data.id}/decide`, { opId: op(), decision: 'changes' })).status).toBe(400); // Kommentar fehlt
    const d = await as(ben).post(`/api/approvals/${r.data.id}/decide`, { opId: op(), decision: 'approved', comment: 'Passt so.' });
    expect(d.data).toMatchObject({ state: 'approved', comment: 'Passt so.' });
    expect(d.data.decidedAt).toBeTruthy();
    expect((await as(ben).post(`/api/approvals/${r.data.id}/decide`, { opId: op(), decision: 'changes', comment: 'doch nicht' })).status).toBe(422);
    expect((await inbox(ana)).find((n) => n.kind === 'approved')).toMatchObject({ fileId });
    // neue Fassung: die Abnahme gilt weiter für Fassung 1 – sichtbar „seitdem geändert“
    await upload(ana, `/api/files/${fileId}/versions`, 'Entwurf.txt', 'Fassung zwei');
    expect((await list(ana, 'file', fileId))[0]).toMatchObject({ state: 'approved', versionNumber: 1, changedSince: true });
    expect((await as(ana).get(`/api/projects/${pid}/overview?today=2026-10-27`)).data.attention.approvals).toBe(0);
  });

  it('Notiz: Version „Zur Abnahme“ entsteht mit der Anfrage; Änderungen erbeten; zurückziehen', async () => {
    const r = await ask(ana, 'page', pageId, ben.id);
    expect(r.data.versionNumber).toBe(1);
    const versions = (await as(ana).get(`/api/pages/${pageId}/versions`)).data.items as { label: string | null; number: number }[];
    expect(versions.find((v) => v.number === 1)?.label).toBe('Zur Abnahme');
    await as(ben).post(`/api/approvals/${r.data.id}/decide`, { opId: op(), decision: 'changes', comment: 'Zielgruppe fehlt.' });
    expect((await inbox(ana)).find((n) => n.kind === 'changes')).toMatchObject({ pageId });
    // zweite Runde: neue Zeile, die erste bleibt
    const r2 = await ask(ana, 'page', pageId, ben.id);
    expect(r2.data.versionNumber).toBe(2);
    expect((await as(ben).post(`/api/approvals/${r2.data.id}/withdraw`, { opId: op() })).status).toBe(403); // nur wer gefragt hat oder Leitung
    expect((await as(ana).post(`/api/approvals/${r2.data.id}/withdraw`, { opId: op() })).data.state).toBe('withdrawn');
    expect((await list(ben, 'page', pageId)).map((x) => [x.state, x.versionNumber])).toEqual([
      ['withdrawn', 2],
      ['changes', 1],
    ]);
    // Verlauf
    const act = (await as(ana).get(`/api/projects/${pid}/activity?limit=50`)).data.items as { meta: { action?: string } }[];
    expect(act.map((x) => x.meta.action)).toEqual(expect.arrayContaining(['approval-requested', 'approval-changes', 'approval-withdrawn', 'approval-approved']));
  });

  it('Aufgabe: Gast nimmt ab (auch mit „ansehen“), fragt aber nicht an; wer den Inhalt nicht sieht, kann nicht gefragt werden', async () => {
    const r = await ask(ana, 'task', taskId, kim.id, { message: 'Bitte freigeben' });
    expect(r.status).toBe(201);
    expect((await inbox(kim)).find((n) => n.kind === 'approval')).toMatchObject({ taskId });
    expect((await list(kim, 'task', taskId))[0]).toMatchObject({ state: 'pending', approverId: kim.id });
    expect((await as(kim).post(`/api/approvals/${r.data.id}/decide`, { opId: op(), decision: 'approved' })).status).toBe(200);
    expect((await ask(kim, 'task', taskId, ana.id)).status).toBe(403);
    // Kim sieht die Datei nicht: weder anfragen noch Liste
    expect((await ask(ana, 'file', fileId, kim.id)).data.message).toMatch(/sieht den Inhalt nicht/);
    expect((await as(kim).get(`/api/projects/${pid}/approvals?kind=file&id=${fileId}`)).status).toBe(404);
    // Aufgabe geändert → seitdem geändert
    const t = (await as(ana).get(`/api/tasks/${taskId}`)).data;
    await new Promise((x) => setTimeout(x, 1100));
    await as(ana).patch(`/api/tasks/${taskId}`, { opId: op(), expectedVersion: t.version, patch: { title: 'Startseite gestalten (v2)' } });
    expect((await list(ana, 'task', taskId))[0]).toMatchObject({ title: 'Startseite gestalten', changedSince: true });
  });

  it('verborgener Bereich: Anfrage und Übersicht respektieren die Sicht', async () => {
    const area = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Intern' })).data;
    await as(ana).patch(`/api/areas/${area.id}`, { opId: op(), expectedVersion: area.version, patch: { visibility: 'team' } });
    const page = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Kalkulation', areaId: area.id })).data;
    expect((await ask(ana, 'page', page.id, ben.id)).status).toBe(422);
    const lead2 = await inviteNewUser(app, admin, ws, 'lea@werft.test');
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: lead2.id, role: 'lead' });
    const r = await ask(ana, 'page', page.id, lead2.id);
    expect(r.status).toBe(201);
    expect((await as(ben).get(`/api/projects/${pid}/overview?today=2026-10-27`)).data.attention.approvals).toBe(0);
    expect((await as(ana).get(`/api/projects/${pid}/overview?today=2026-10-27`)).data.attention.approvals).toBe(1);
    expect((await as(ben).get(`/api/projects/${pid}/approvals?kind=page&id=${page.id}`)).status).toBe(404);
  });

});
