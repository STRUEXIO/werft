import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Linked = { kind: string; id: string; title: string; relation?: string | null; viaFeedback?: number | null; fixed?: boolean; version?: number | null; approval?: { state: string; versionNumber: number | null } | null };
type Step = { kind: string; key: string; target: { id: string; title: string }; canAct: boolean; version?: number; current?: number; n?: number; also?: string[] };

/**
 * Project Island W11/W12: Contexts with occasion (“Originated from”, “Arising from”, “For examination”) in both
 * directions, without information leaks; next steps per role, only from the visible.
 */
dbDescribe('Relationships and next steps (W11/W12)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let gina: User;
  let pid: string;
  let listId: string;
  let page: string;
  let fid: string;
  const today = new Date().toISOString().slice(0, 10);
  const as = (u: User) => client(app, u.cookie);
  const linksOf = async (u: User, kind: string, id: string) => (await as(u).get(`/api/projects/${pid}/links?kind=${kind}&id=${id}`)).data.items as Linked[];
  const steps = async (u: User, area = '') => (await as(u).get(`/api/projects/${pid}/next-steps?today=${today}${area}`)).data.items as Step[];
  const put = (u: User, url: string, name: string, body: string) =>
    app.request(url, { method: 'POST', headers: { cookie: u.cookie, origin: 'http://localhost:3999', 'x-werft-upload': '1', 'content-type': 'text/plain', 'x-file-name': name }, body: new Uint8Array(Buffer.from(body)) });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    const p = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Agentur' })).data;
    pid = p.id;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['docs', 'files', 'talk', 'overview'] } });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    listId = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists[0].id;
    page = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Konzept' })).data.id;
    fid = (await (await put(ana, `/api/projects/${pid}/files?opId=${op()}`, 'Entwurf.txt', 'eins')).json()).file.id;
    const g = (await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'gina@kunde.test', access: 'comment', wholeProject: true, areaIds: [] })).data;
    const acc = await client(app).post(`/api/invitations/${g.acceptUrl.split('/').pop()}/accept`, { name: 'Gina Kundin', password: 'geheim-1234' });
    const cookie = cookieFrom(acc.res);
    gina = { cookie, id: (await client(app, cookie).get('/api/me')).data.user.id };
  });

  it('Note → Task: an operation with text status; occasion in both directions; repetition does not produce a double', async () => {
    const body = { opId: op(), title: 'Startseite texten', quote: 'Die Startseite braucht einen klaren Satz.' };
    const r1 = await as(ana).post(`/api/pages/${page}/task`, body);
    expect(r1.status).toBe(201);
    const r2 = await as(ana).post(`/api/pages/${page}/task`, body);
    expect(r2.data.task.id).toBe(r1.data.task.id);
    const t = (await as(ana).get(`/api/tasks/${r1.data.task.id}`)).data;
    expect(t.description).toContain('> Die Startseite braucht einen klaren Satz.');
    expect(t.description).toContain('Aus einer Notiz, Stand');
    expect(t.description).not.toContain('Konzept');
    expect((await linksOf(ana, 'page', page)).find((x) => x.id === t.id)?.relation).toBe('derived');
    expect((await linksOf(ana, 'task', t.id)).find((x) => x.id === page)?.relation).toBe('origin');
    // Guests with “comments” may not do this
    expect((await as(gina).post(`/api/pages/${page}/task`, { opId: op(), title: 'x' })).status).toBe(403);
  });

  it('Recall → Task: file is occasion (with version); approval status at the reference', async () => {
    const c = (await as(gina).post(`/api/files/${fid}/comments`, { opId: op(), id: randomUUID(), body: 'Farbe dunkler' })).data;
    const task = (await as(ben).post(`/api/files/${fid}/comments/${c.id}/task`, { opId: op(), title: 'Farbe anpassen' })).data.task;
    const fromTask = (await linksOf(ben, 'task', task.id)).find((x) => x.id === fid)!;
    expect(fromTask).toMatchObject({ relation: 'origin', viaFeedback: 1, version: 1, approval: null });
    expect((await linksOf(ben, 'file', fid)).find((x) => x.id === task.id)?.relation).toBe('derived');
    const ap = await as(ana).post(`/api/projects/${pid}/approvals`, { opId: op(), id: randomUUID(), kind: 'file', targetId: fid, approverId: gina.id });
    expect(ap.status, JSON.stringify(ap.data)).toBe(201);
    expect((await linksOf(ben, 'task', task.id)).find((x) => x.id === fid)?.approval).toMatchObject({ state: 'pending', versionNumber: 1 });
    // File only linked manually + open approval = “For verification”
    const other = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Druckfreigabe', listId })).data;
    await as(ana).put(`/api/files/${fid}/links`, { opId: op(), taskId: other.id, on: true });
    expect((await linksOf(ana, 'task', other.id)).find((x) => x.id === fid)?.relation).toBe('review');
  });

  it('Conversation → Task: topic shows the task (not solvable), task shows the topic as an occasion', async () => {
    const topic = randomUUID();
    await as(ana).post(`/api/projects/${pid}/topics`, { opId: op(), id: topic, title: 'Schriftwahl', body: 'Welche Schrift?' });
    const task = (await as(ana).post(`/api/topics/${topic}/task`, { opId: op(), title: 'Schrift lizenzieren' })).data.task;
    expect((await linksOf(ana, 'topic', topic)).find((x) => x.id === task.id)).toMatchObject({ relation: 'derived', fixed: true });
    expect((await linksOf(ana, 'task', task.id)).find((x) => x.id === topic)).toMatchObject({ relation: 'origin', fixed: true });
  });

  it('Limited content: references disappear for guests, titles are not revealed', async () => {
    const a = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Intern' })).data;
    await as(ana).patch(`/api/areas/${a.id}`, { opId: op(), expectedVersion: a.version, patch: { visibility: 'team' } });
    const secret = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Kalkulation geheim', areaId: a.id })).data.id;
    // ADR 0112: Task is created in the area of the note (never in “General”) – for guests neither task nor occasion
    expect((await as(ana).post(`/api/pages/${secret}/task`, { opId: op(), title: 'Preise prüfen', quote: 'Marge 30 %' })).data.code).toBe('no_safe_list');
    const task = (await as(ana).post(`/api/pages/${secret}/task`, { opId: op(), title: 'Preise prüfen', quote: 'Marge 30 %', safeList: true })).data.task;
    expect((await as(gina).get(`/api/tasks/${task.id}`)).status).toBe(404);
    const fromGuest = await as(gina).get(`/api/projects/${pid}/links?kind=task&id=${task.id}`);
    expect(JSON.stringify(fromGuest.data ?? {})).not.toContain('Kalkulation');
    expect((await linksOf(ana, 'task', task.id)).some((x) => x.title === 'Kalkulation geheim')).toBe(true);
  });

  it('Next steps per role: approval for the guest, feedback for the dropper, no assignment request for guests', async () => {
    const g = await steps(gina);
    expect(g.find((s) => s.kind === 'approval')?.target.id).toBe(fid);
    // ana has dropped the version; the feedback from Gina has not been clarified
    const a = await steps(ana);
    expect(a.find((s) => s.kind === 'approval')).toBeUndefined();
    // File feedback: same file is only available once – approval? no, Ana does not accept → “feedback”
    expect(a.find((s) => s.target.id === fid)?.kind).toBe('feedback');
    // Urgent task without responsible
    const urgent = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Domain verlängern', listId, priority: 1 })).data;
    expect((await steps(ben)).find((s) => s.target.id === urgent.id)).toMatchObject({ kind: 'unassigned', canAct: true });
    expect((await steps(gina)).find((s) => s.target.id === urgent.id)).toBeUndefined();
  });

  it('Previous predecessor completed → “can start” (without change of status); new version after approval; decision without implementation', async () => {
    const before = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Texte liefern', listId })).data;
    const after = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Seite bauen', listId, assigneeIds: [ben.id] })).data;
    await as(ana).patch(`/api/tasks/${after.id}/dependencies`, { opId: op(), add: [before.id], remove: [] });
    expect((await steps(ben)).find((s) => s.target.id === after.id)).toBeUndefined();
    await as(ana).patch(`/api/tasks/${before.id}`, { opId: op(), expectedVersion: before.version, patch: { completed: true } });
    expect((await steps(ben)).find((s) => s.target.id === after.id)?.kind).toBe('ready');
    const statusAfter = (await as(ben).get(`/api/tasks/${after.id}`)).data.statusId;
    expect(statusAfter).toBe(after.statusId);
    // new version, approval referred to version 1 → for the requestor
    await put(ana, `/api/projects/${pid}/files?same=version&opId=${op()}`, 'Entwurf.txt', 'zwei');
    expect((await steps(ana)).find((s) => s.kind === 'version' || !!s.also?.includes('version'))).toMatchObject({ target: { id: fid }, version: 1, current: 2 });
    expect((await steps(ben)).find((s) => s.kind === 'version' || !!s.also?.includes('version'))).toBeUndefined();
    // Decision without linked task
    const topic = randomUUID();
    await as(ana).post(`/api/projects/${pid}/topics`, { opId: op(), id: topic, title: 'Farbwelt', body: 'Blau oder Grün?' });
    await as(ana).post(`/api/topics/${topic}/decisions`, { opId: op(), id: randomUUID(), text: 'Blau' });
    expect((await steps(ben)).find((s) => s.target.id === topic)?.kind).toBe('decision');
    expect((await steps(gina)).find((s) => s.target.id === topic)).toBeUndefined();
    await as(ana).post(`/api/topics/${topic}/task`, { opId: op(), title: 'Blau umsetzen' });
    expect((await steps(ben)).find((s) => s.target.id === topic)).toBeUndefined();
  });
});
