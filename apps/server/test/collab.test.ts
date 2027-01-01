import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Notification = { kind: string; taskId: string; title: string; excerpt: string | null; actorId: string; readAt: string | null; id: string };

/**
 * Package P6 “Cooperation”: comments with mentions and reactions, attachments, follow-up, notifications,
 * history.
 */
dbDescribe('Cooperation', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let cara: User;
  let fremd: User;
  let pid: string;
  let taskId: string;
  const as = (u: User) => client(app, u.cookie);
  const inbox = async (u: User) => (await as(u).get('/api/notifications')).data as { items: Notification[]; unread: number };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    cara = await inviteNewUser(app, admin, ws, 'cara@werft.test');
    fremd = await inviteNewUser(app, admin, ws, 'fremd@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommercamp' })).data.id;
    for (const u of [ben, cara]) await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: u.id });
    taskId = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Busse buchen' })).data.id;
  });

  it('Mentioned comment: Mentioned gets “mentioned”, following “new comment” – no one doubles, never you yourself', async () => {
    const r = await as(ben).post(`/api/tasks/${taskId}/comments`, { opId: op(), body: `Frage an <@${ana.id}>: Reisebus oder Linienbus? <@${fremd.id}>` });
    expect(r.status).toBe(201);
    const a = await inbox(ana);
    expect(a.items.map((n) => n.kind)).toEqual(['mention']); // Ana follows (creator) AND is mentioned only once
    expect(a.items[0]).toMatchObject({ taskId, title: 'Busse buchen', actorId: ben.id });
    expect(a.items[0]!.excerpt).toContain('@ana');
    expect((await inbox(ben)).items).toHaveLength(0);
    expect((await inbox(fremd)).items).toHaveLength(0); // no project member → Mention without effect
    // Cara comments: Ana (creator) and Ben (has commented) follow
    await as(cara).post(`/api/tasks/${taskId}/comments`, { opId: op(), body: 'Ich frage beim Busunternehmen an.' });
    expect((await inbox(ben)).items.map((n) => n.kind)).toEqual(['comment']);
    expect((await inbox(ana)).items.map((n) => n.kind)).toEqual(['comment', 'mention']);
    const t = (await as(ana).get(`/api/tasks/${taskId}`)).data;
    expect(t).toMatchObject({ commentCount: 2, version: 1 }); // Comments do not change the task (no new version)
  });

  it('Comments: List old → new, author edited only, version conflict, newly mentioned are notified', async () => {
    const list = (await as(cara).get(`/api/tasks/${taskId}/comments`)).data;
    expect(list.items.map((c: { body: string }) => c.body.slice(0, 5))).toEqual(['Frage', 'Ich f']);
    const mine = list.items[1];
    expect((await as(ben).patch(`/api/comments/${mine.id}`, { opId: op(), expectedVersion: mine.version, body: 'x' })).status).toBe(403);
    const ok = await as(cara).patch(`/api/comments/${mine.id}`, { opId: op(), expectedVersion: mine.version, body: `Ich frage an, <@${ben.id}> kennt jemanden.` });
    expect(ok.data).toMatchObject({ version: 2 });
    expect(ok.data.editedAt).toBeTruthy();
    expect((await as(cara).patch(`/api/comments/${mine.id}`, { opId: op(), expectedVersion: 1, body: 'alt' })).status).toBe(409);
    expect((await inbox(ben)).items.map((n) => n.kind)).toEqual(['mention', 'comment']);
  });

  it('Reactions as delta, only from the fixed selection; repetition of the same opId is safe', async () => {
    const c = (await as(ana).get(`/api/tasks/${taskId}/comments`)).data.items[0];
    const opId = op();
    await as(ana).post(`/api/comments/${c.id}/reactions`, { opId, emoji: '👍', on: true });
    const again = await as(ana).post(`/api/comments/${c.id}/reactions`, { opId, emoji: '👍', on: true });
    await as(cara).post(`/api/comments/${c.id}/reactions`, { opId: op(), emoji: '👍', on: true });
    const r = await as(ben).post(`/api/comments/${c.id}/reactions`, { opId: op(), emoji: '🎉', on: true });
    expect(r.data.reactions).toEqual([
      { emoji: '👍', userIds: [ana.id, cara.id] },
      { emoji: '🎉', userIds: [ben.id] },
    ]);
    expect(again.status).toBe(200);
    expect((await as(ana).post(`/api/comments/${c.id}/reactions`, { opId: op(), emoji: '💩', on: true })).status).toBe(400);
  });

  it('Erase only own or as a line; undo; counter follows', async () => {
    const list = (await as(ana).get(`/api/tasks/${taskId}/comments`)).data.items;
    const caras = list[1];
    expect((await as(ben).del(`/api/comments/${caras.id}`, { opId: op() })).status).toBe(403);
    expect((await as(ana).del(`/api/comments/${caras.id}`, { opId: op() })).status).toBe(200); // Ana is the lead
    expect((await as(ana).get(`/api/tasks/${taskId}`)).data.commentCount).toBe(1);
    expect((await as(cara).post(`/api/comments/${caras.id}/restore`, { opId: op() })).status).toBe(200);
    expect((await as(ana).get(`/api/tasks/${taskId}/comments`)).data.items).toHaveLength(2);
  });

  it('Assignment and completion of notification; follow can be disabled', async () => {
    await as(ana).patch(`/api/tasks/${taskId}/assignees`, { opId: op(), add: [cara.id, ana.id], remove: [] });
    expect((await inbox(cara)).items[0]).toMatchObject({ kind: 'assigned', actorId: ana.id });
    expect((await inbox(ana)).items.some((n) => n.kind === 'assigned')).toBe(false); // not themselves
    expect((await as(ben).put(`/api/tasks/${taskId}/follow`, { opId: op(), on: false })).data).toMatchObject({ following: false });
    const t = (await as(ana).get(`/api/tasks/${taskId}`)).data;
    await as(cara).patch(`/api/tasks/${taskId}`, { opId: op(), expectedVersion: t.version, patch: { completed: true } });
    expect((await inbox(ana)).items[0]).toMatchObject({ kind: 'completed', actorId: cara.id });
    expect((await inbox(ben)).items.some((n) => n.kind === 'completed')).toBe(false);
    expect((await as(ben).get(`/api/tasks/${taskId}/follow`)).data).toEqual({ following: false, count: 2 });
  });

  it('Entrance: Mark read (single, all); who leaves the project, does not see its notifications anymore', async () => {
    const a = await inbox(ana);
    expect(a.unread).toBe(a.items.length);
    const r = await as(ana).post('/api/notifications/read', { opId: op(), ids: [a.items[0]!.id] });
    expect(r.data.unread).toBe(a.items.length - 1);
    await as(ana).post('/api/notifications/read', { opId: op(), all: true });
    expect((await as(ana).get('/api/notifications/unread')).data.unread).toBe(0);
    // Other users’ notifications cannot be marked as read
    const b = await inbox(ben);
    await as(ana).post('/api/notifications/read', { opId: op(), ids: [b.items[0]!.id] });
    expect((await inbox(ben)).unread).toBe(b.unread);
    const members = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.members;
    const benM = members.find((m: { userId: string }) => m.userId === ben.id);
    await as(ana).del(`/api/projects/${pid}/members/${ben.id}`, { opId: op(), expectedVersion: benM.version });
    expect(await inbox(ben)).toMatchObject({ items: [], unread: 0 });
  });

  it('Attachments: upload (raw), do not double-down, download safely, limits', async () => {
    const upload = (u: User, name: string, type: string, body: string | Uint8Array, opId = op(), headers: Record<string, string> = { 'x-werft-upload': '1' }) =>
      app.request(`/api/tasks/${taskId}/attachments?opId=${opId}`, {
        method: 'POST',
        headers: { cookie: u.cookie, origin: 'http://localhost:3999', 'content-type': type, 'x-file-name': encodeURIComponent(name), ...headers },
        body: body as BodyInit,
      });
    expect((await upload(cara, 'a.txt', 'text/plain', 'x', op(), {})).status).toBe(400); // Without head rejected
    const opId = op();
    const r1 = await upload(cara, '../../Angebot Busfirma.pdf', 'application/pdf', '%PDF-1.4 Testinhalt', opId);
    expect(r1.status).toBe(201);
    const a1 = await r1.json();
    expect(a1).toMatchObject({ name: 'Angebot Busfirma.pdf', mime: 'application/pdf', size: 19 });
    const r2 = await upload(cara, '../../Angebot Busfirma.pdf', 'application/pdf', '%PDF-1.4 Testinhalt', opId);
    expect((await r2.json()).id).toBe(a1.id);
    const list = (await as(ana).get(`/api/tasks/${taskId}/attachments`)).data.items;
    expect(list).toHaveLength(1);
    expect((await as(ana).get(`/api/tasks/${taskId}`)).data.attachmentCount).toBe(1);

    const dl = await app.request(`/api/attachments/${a1.id}?inline=1`, { headers: { cookie: ana.cookie } });
    expect(await dl.text()).toBe('%PDF-1.4 Testinhalt');
    expect(dl.headers.get('content-disposition')).toMatch(/^attachment;/); // PDF never embedded
    expect(dl.headers.get('content-type')).toBe('application/octet-stream');
    expect(dl.headers.get('x-content-type-options')).toBe('nosniff');
    const range = await app.request(`/api/attachments/${a1.id}`, { headers: { cookie: ana.cookie, range: 'bytes=0-4' } });
    expect(range.status).toBe(206);
    expect(range.headers.get('content-range')).toBe('bytes 0-4/19');
    expect(await range.text()).toBe('%PDF-');
    expect((await app.request(`/api/attachments/${a1.id}`, { headers: { cookie: ana.cookie, range: 'bytes=99-' } })).status).toBe(416);
    expect((await as(ana).get(`/api/attachments/${a1.id}/preview`)).data.state).toBe('none');
    for (const suffix of ['', '/preview', '/preview.pdf']) {
      expect((await app.request(`/api/attachments/${a1.id}${suffix}`, { headers: { cookie: fremd.cookie, range: 'bytes=0-4' } })).status).toBe(404);
    }
    const png = await (await upload(cara, 'foto.png', 'image/png', new Uint8Array([137, 80, 78, 71]))).json();
    const pdl = await app.request(`/api/attachments/${png.id}?inline=1`, { headers: { cookie: ana.cookie } });
    expect(pdl.headers.get('content-type')).toBe('image/png');
    expect(pdl.headers.get('content-disposition')).toMatch(/^inline;/);
    const svg = await (await upload(cara, 'x.svg', 'image/svg+xml', '<svg onload="alert(1)"/>')).json();
    expect((await app.request(`/api/attachments/${svg.id}?inline=1`, { headers: { cookie: ana.cookie } })).headers.get('content-disposition')).toMatch(/^attachment;/);

    expect((await app.request(`/api/attachments/${a1.id}`, { headers: { cookie: fremd.cookie } })).status).toBe(404);
    expect((await upload(fremd, 'f.txt', 'text/plain', 'x')).status).toBe(404);
    expect((await as(ben).del(`/api/attachments/${a1.id}`, { opId: op() })).status).toBe(404); // Ben is no longer in the project
    expect((await as(ana).del(`/api/attachments/${a1.id}`, { opId: op() })).status).toBe(200);
    expect((await app.request(`/api/attachments/${a1.id}`, { headers: { cookie: ana.cookie } })).status).toBe(404);
    expect((await as(ana).get(`/api/attachments/${a1.id}/preview`)).status).toBe(404);
    expect((await as(ana).get(`/api/attachments/${a1.id}/preview.pdf`)).status).toBe(404);
    expect((await as(cara).post(`/api/attachments/${a1.id}/restore`, { opId: op() })).status).toBe(200);

    process.env.WERFT_MAX_UPLOAD_MB = '0.00001';
    try {
      expect((await upload(cara, 'gross.bin', 'application/octet-stream', 'x'.repeat(100))).status).toBe(413);
    } finally {
      delete process.env.WERFT_MAX_UPLOAD_MB;
    }
  });

  it('History: Professional steps in order, filterable per task, only for members', async () => {
    const all = (await as(ana).get(`/api/projects/${pid}/activity`)).data.items as { meta: { action: string; taskId?: string } }[];
    const actions = all.map((x) => x.meta.action).reverse();
    expect(actions).toEqual(['created', 'commented', 'commented', 'assigned', 'completed', 'attached', 'attached', 'attached']);
    const forTask = (await as(ana).get(`/api/projects/${pid}/activity?task=${taskId}&limit=2`)).data;
    expect(forTask.items).toHaveLength(2);
    expect(forTask.next).toBeTruthy();
    expect((await as(fremd).get(`/api/projects/${pid}/activity`)).status).toBe(404);
  });

  it('keeps self-assignment on creation and notifies only the other assignee', async () => {
    for (const assigneeIds of [[ana.id], [ana.id, cara.id]]) {
      const result = await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Review', assigneeIds });
      expect(result.status).toBe(201);
      expect([...result.data.assigneeIds].sort()).toEqual([...assigneeIds].sort());
      const assigned = async (u: User) => (await inbox(u)).items.filter(n => n.kind === 'assigned' && n.taskId === result.data.id);
      expect(await assigned(ana)).toHaveLength(0);
      expect(await assigned(cara)).toHaveLength(assigneeIds.length - 1);
    }
  });
});
