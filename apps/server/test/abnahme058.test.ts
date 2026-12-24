import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Abnahme 0.58 F02: Rückmeldungen vorhandener Arbeit zuordnen – zwei Rückmeldungen an dieselbe bestehende Aufgabe,
 * keine Kopie, beide Richtungen, Wiederholung/Parallelität/gelöschte und verborgene Aufgaben, Erledigen klärt nichts.
 */
dbDescribe('Abnahme 0.58 – Rückmeldung bestehender Aufgabe zuordnen (F02)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let gina: User;
  let pid: string;
  let listId: string;
  let fid: string;
  let task: { id: string; version: number };
  const as = (u: User) => client(app, u.cookie);
  const comment = async (body: string) => (await as(ana).post(`/api/files/${fid}/comments`, { opId: op(), id: randomUUID(), body })).data as { id: string; version: number };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    const p = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Workshop' })).data;
    pid = p.id;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['files'] } });
    listId = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists[0].id;
    task = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Einladung gestalten', listId })).data;
    const up = await app.request(`/api/projects/${pid}/files?opId=${op()}`, { method: 'POST', headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'x-werft-upload': '1', 'content-type': 'text/plain', 'x-file-name': 'Einladung.txt' }, body: new Uint8Array(Buffer.from('eins')) });
    fid = (await up.json()).file.id;
    const g = (await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'gina@kunde.test', access: 'edit', wholeProject: true, areaIds: [] })).data;
    const acc = await client(app).post(`/api/invitations/${g.acceptUrl.split('/').pop()}/accept`, { name: 'Gina', password: 'geheim-1234' });
    const cookie = cookieFrom(acc.res);
    gina = { cookie, id: (await client(app, cookie).get('/api/me')).data.user.id };
  });

  it('zwei Rückmeldungen derselben bestehenden Aufgabe zuordnen – keine Kopie, Titel/Beschreibung unberührt, beide Richtungen', async () => {
    const before = (await as(ana).get(`/api/projects/${pid}/tasks?state=open`)).data.items.length;
    const c1 = await comment('Beginn ergänzen');
    const c2 = await comment('Ort fehlt');
    const body = { opId: op(), expectedVersion: c1.version, taskId: task.id };
    const r1 = await as(ana).put(`/api/files/${fid}/comments/${c1.id}/task`, body);
    expect(r1.status).toBe(200);
    expect(r1.data.task).toMatchObject({ id: task.id, title: 'Einladung gestalten' });
    // Wiederholung mit derselben opId: dasselbe Ergebnis
    expect((await as(ana).put(`/api/files/${fid}/comments/${c1.id}/task`, body)).data.version).toBe(r1.data.version);
    await as(ana).put(`/api/files/${fid}/comments/${c2.id}/task`, { opId: op(), expectedVersion: c2.version, taskId: task.id });
    expect((await as(ana).get(`/api/projects/${pid}/tasks?state=open`)).data.items.length).toBe(before);
    const t = (await as(ana).get(`/api/tasks/${task.id}`)).data;
    expect(t.title).toBe('Einladung gestalten');
    expect(t.description ?? '').toBe('');
    const fb = (await as(ana).get(`/api/tasks/${task.id}/feedback`)).data.items as { id: string; versionNumber: number; fileName: string }[];
    expect(fb.map((x) => x.id).sort()).toEqual([c1.id, c2.id].sort());
    expect(fb[0]).toMatchObject({ fileName: 'Einladung.txt', versionNumber: 1 });
    const links = (await as(ana).get(`/api/projects/${pid}/links?kind=task&id=${task.id}`)).data.items as { id: string; relation: string }[];
    expect(links.find((x) => x.id === fid)?.relation).toBe('feedback');
    const items = (await as(ana).get(`/api/files/${fid}/comments`)).data.items as { id: string; task: { id: string } | null }[];
    expect(items.filter((x) => x.task?.id === task.id)).toHaveLength(2);
  });

  it('parallele Änderung (alte Version) = Konflikt; gelöschte und fremde Aufgaben = 404; Gast mit „Bearbeiten“ darf, ohne Sicht nicht', async () => {
    const c = await comment('Logo zu klein');
    await as(ana).put(`/api/files/${fid}/comments/${c.id}/task`, { opId: op(), expectedVersion: c.version, taskId: task.id });
    expect((await as(ana).put(`/api/files/${fid}/comments/${c.id}/task`, { opId: op(), expectedVersion: c.version, taskId: null })).status).toBe(409);
    const gone = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Weg', listId })).data;
    await as(ana).del(`/api/tasks/${gone.id}`, { opId: op() });
    const c3 = await comment('Farbe');
    expect((await as(ana).put(`/api/files/${fid}/comments/${c3.id}/task`, { opId: op(), expectedVersion: c3.version, taskId: gone.id })).status).toBe(404);
    expect((await as(ana).put(`/api/files/${fid}/comments/${c3.id}/task`, { opId: op(), expectedVersion: c3.version, taskId: randomUUID() })).status).toBe(404);
    // Team-Bereich: die Gästin sieht die Aufgabe nicht → kann nicht zuordnen
    const a = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Intern' })).data;
    await as(ana).patch(`/api/areas/${a.id}`, { opId: op(), expectedVersion: a.version, patch: { visibility: 'team' } });
    const lt = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Intern', areaId: a.id })).data.id;
    const secret = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Interne Kalkulation', listId: lt })).data;
    expect((await as(gina).put(`/api/files/${fid}/comments/${c3.id}/task`, { opId: op(), expectedVersion: c3.version, taskId: secret.id })).status).toBe(404);
    expect((await as(gina).put(`/api/files/${fid}/comments/${c3.id}/task`, { opId: op(), expectedVersion: c3.version, taskId: task.id })).status).toBe(200);
    // lösen
    const cur = (await as(ana).get(`/api/files/${fid}/comments`)).data.items.find((x: { id: string }) => x.id === c3.id);
    const un = await as(ana).put(`/api/files/${fid}/comments/${c3.id}/task`, { opId: op(), expectedVersion: cur.version, taskId: null });
    expect(un.data.task).toBeNull();
  });

  it('Erledigen der Aufgabe klärt keine Rückmeldung; Geklärtes erledigt die Aufgabe nicht', async () => {
    const t = (await as(ana).get(`/api/tasks/${task.id}`)).data;
    await as(ana).patch(`/api/tasks/${task.id}`, { opId: op(), expectedVersion: t.version, patch: { completed: true } });
    const fb = (await as(ana).get(`/api/tasks/${task.id}/feedback`)).data.items as { state: string }[];
    expect(fb.every((x) => x.state === 'open')).toBe(true);
    const done = (await as(ana).get(`/api/tasks/${task.id}`)).data;
    await as(ana).patch(`/api/tasks/${task.id}`, { opId: op(), expectedVersion: done.version, patch: { completed: false } });
    const c = (await as(ana).get(`/api/files/${fid}/comments`)).data.items.find((x: { task: { id: string } | null; parentId: string | null }) => x.task?.id === task.id && !x.parentId);
    await as(ana).patch(`/api/files/${fid}/comments/${c.id}`, { opId: op(), expectedVersion: c.version, patch: { state: 'resolved' } });
    expect((await as(ana).get(`/api/tasks/${task.id}`)).data.completedAt).toBeNull();
  });
});

/**
 * Abnahme 0.58 F03: eine führende Projektmitte – ein dringender, unzugewiesener, heute fälliger Vorgang, der auf
 * meine Abnahme wartet, ergibt EINE Zeile mit allen Anlässen; Summen im Projektstand bleiben korrekt; offene
 * Datei-Rückmeldungen zählen gleichrangig.
 */
dbDescribe('Abnahme 0.58 – eine führende Projektmitte (F03)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User;
  let ben: User;
  let pid: string;
  const today = new Date().toISOString().slice(0, 10);
  const as = (u: User) => client(app, u.cookie);

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    const p = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommerfest' })).data;
    pid = p.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const cur = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: cur.version, patch: { tools: ['overview', 'files'] } });
  });

  it('ein Vorgang, alle Gründe in einer Zeile; Summen bleiben korrekt', async () => {
    const t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Ablauf freigeben', dueDate: today })).data;
    await as(ben).post(`/api/projects/${pid}/approvals`, { opId: op(), id: randomUUID(), kind: 'task', targetId: t.id, approverId: ana.id });
    const items = (await as(ana).get(`/api/projects/${pid}/next-steps?today=${today}`)).data.items as { kind: string; also?: string[]; due?: string; target: { id: string } }[];
    const mine = items.filter((x) => x.target.id === t.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ kind: 'approval', also: ['unassigned'], due: today });
    const o = (await as(ana).get(`/api/projects/${pid}/overview?today=${today}`)).data;
    expect(o.attention).toMatchObject({ unassigned: 1, approvals: 1, feedback: 0 });
  });

  it('offene Datei-Rückmeldungen zählen im Projektstand (Antworten und Geklärtes nicht)', async () => {
    const up = await app.request(`/api/projects/${pid}/files?opId=${op()}`, { method: 'POST', headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'x-werft-upload': '1', 'content-type': 'text/plain', 'x-file-name': 'Plakat.txt' }, body: new Uint8Array(Buffer.from('eins')) });
    const fid = (await up.json()).file.id;
    const c1 = (await as(ben).post(`/api/files/${fid}/comments`, { opId: op(), id: randomUUID(), body: 'Logo größer' })).data;
    await as(ben).post(`/api/files/${fid}/comments`, { opId: op(), id: randomUUID(), body: 'Datum fehlt' });
    await as(ana).post(`/api/files/${fid}/comments`, { opId: op(), id: randomUUID(), body: 'Mache ich', parentId: c1.id });
    let o = (await as(ana).get(`/api/projects/${pid}/overview?today=${today}`)).data;
    expect(o.attention.feedback).toBe(2);
    expect(o.attention.feedbackFiles).toEqual([expect.objectContaining({ id: fid, title: 'Plakat.txt', n: 2 })]);
    await as(ana).patch(`/api/files/${fid}/comments/${c1.id}`, { opId: op(), expectedVersion: c1.version, patch: { state: 'resolved' } });
    o = (await as(ana).get(`/api/projects/${pid}/overview?today=${today}`)).data;
    expect(o.attention.feedback).toBe(1);
  });
});
