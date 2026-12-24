import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { beforeAll, expect, it } from 'vitest';
import { db, schema } from '../src/platform/db/index.js';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

dbDescribe('Bezüge im Aufgabenprotokoll', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, admin: string, ws: string, pid: string, tid: string, hidden: string, cid: string, other: string, guest: string, approval: string, decision: string;
  let member: Awaited<ReturnType<typeof inviteNewUser>>;
  const a = () => client(app, admin);
  const link = (kind: string, id: string, on = true) => a().put('/api/projects/' + pid + '/links', { opId: op(), from: { kind: 'comment', id: cid }, to: { kind, id }, on });
  const links = (cookie: string, kind: string, id: string) => client(app, cookie).get('/api/projects/' + pid + '/links?kind=' + kind + '&id=' + id);
  beforeAll(async () => {
    await resetDatabase(); app = await makeApp(); ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    member = await inviteNewUser(app, admin, ws, 'pruefer@werft.test');
    const p = (await a().post('/api/workspaces/' + ws + '/projects', { opId: op(), name: 'Bezüge' })).data; pid = p.id;
    await a().patch('/api/projects/' + pid, { opId: op(), expectedVersion: p.version, patch: { tools: ['docs', 'files', 'talk', 'approvals', 'journal'] } });
    await a().post('/api/projects/' + pid + '/members', { opId: op(), userId: member.id });
    tid = (await a().post('/api/projects/' + pid + '/tasks', { opId: op(), title: 'Newsletter öffentlich' })).data.id;
    hidden = (await a().post('/api/projects/' + pid + '/tasks', { opId: op(), title: 'Newsletter intern' })).data.id;
    cid = (await a().post('/api/tasks/' + tid + '/comments', { opId: op(), body: 'Newsletter Entscheidung', protocol: { kind: 'decision', expectation: '', result: '', status: 'pending' } })).data.id;
    other = (await a().post('/api/tasks/' + hidden + '/comments', { opId: op(), body: 'Newsletter vertrauliche Erkenntnis' })).data.id;
    const inv = await a().post('/api/projects/' + pid + '/guests', { opId: op(), email: 'gast@extern.test', access: 'comment', wholeProject: false, taskIds: [tid], areaIds: [] });
    guest = cookieFrom((await client(app).post('/api/invitations/' + inv.data.acceptUrl.split('/').pop() + '/accept', { name: 'Gast', password: 'geheim-1234' })).res);
    const r = await a().post('/api/projects/' + pid + '/approvals', { opId: op(), id: randomUUID(), kind: 'task', targetId: hidden, approverId: member.id });
    expect(r.status, JSON.stringify(r.data)).toBe(201); approval = r.data.id;
    decision = randomUUID(); expect((await a().post('/api/projects/' + pid + '/decisions', { opId: op(), id: decision, question: 'Newsletter freigeben?', responsibleId: member.id })).status).toBe(201);
  });
  it('verknüpft Kommentare, Aufgaben, Notizen, Dateien, Gespräche und beide Freigabearten beidseitig', async () => {
    const pageId = randomUUID(), topicId = randomUUID();
    expect((await a().post('/api/projects/' + pid + '/pages', { opId: op(), id: pageId, title: 'Newsletter Notiz' })).status).toBe(201);
    expect((await a().post('/api/projects/' + pid + '/topics', { opId: op(), id: topicId, title: 'Newsletter Gespräch', body: 'Besprechen' })).status).toBe(201);
    const uploaded = await app.request('/api/projects/' + pid + '/files?opId=' + op(), { method: 'POST', headers: { cookie: admin, origin: 'http://localhost:3999', 'content-type': 'text/plain', 'x-file-name': 'Newsletter.txt', 'x-werft-upload': '1' }, body: 'Original' });
    expect(uploaded.status).toBe(201); const file = (await uploaded.json()).file.id;
    for (const [kind, targetId] of [['file', file], ['page', pageId]]) {
      const r = await a().post('/api/projects/' + pid + '/approvals', { opId: op(), id: randomUUID(), kind, targetId, approverId: member.id });
      expect(r.status).toBe(201);
      expect((await a().get('/api/approvals/' + r.data.id)).status).toBe(200);
      expect((await client(app, guest).get('/api/approvals/' + r.data.id)).status).toBe(404);
    }
    for (const [kind, id] of [['task', hidden], ['comment', other], ['page', pageId], ['file', file], ['topic', topicId], ['decision', decision], ['approval', approval]]) {
      expect((await link(kind!, id!)).status).toBe(200);
      expect((await links(admin, kind!, id!)).data.items).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'comment', id: cid, taskId: tid })]));
    }
    expect((await links(admin, 'comment', cid)).data.items).toHaveLength(7);
    expect((await a().get('/api/approvals/' + approval)).data.state).toBe('pending');
    expect((await a().get('/api/decisions/' + decision)).data.state).toBe('open');
    expect((await link('comment', cid)).status).toBe(422);
    const found = (await a().get('/api/search?project=' + pid + '&q=Newsletter')).data;
    expect(found.comments.map((x: { id: string }) => x.id)).toContain(other);
    expect(found.approvals.map((x: { id: string }) => x.id)).toContain(approval);
    expect(found.approvals).toHaveLength(3);
    expect(found.decisions.map((x: { id: string }) => x.id)).toContain(decision);
  });
  it('verrät Gästen weder verborgene Kommentare noch aufgabenbezogene Abnahmen – auch nicht über Rückverweise', async () => {
    expect((await links(guest, 'comment', other)).status).toBe(404);
    expect((await links(guest, 'comment', cid)).data.items.map((x: { id: string }) => x.id)).not.toContain(other);
    expect((await links(guest, 'comment', cid)).data.items.map((x: { id: string }) => x.id)).not.toContain(approval);
    expect((await client(app, guest).get('/api/approvals/' + approval)).status).toBe(404);
    expect((await client(app, guest).get('/api/tasks/' + hidden + '/comments?commentId=' + other)).status).toBe(404);
    const found = (await client(app, guest).get('/api/search?project=' + pid + '&q=Newsletter')).data;
    expect(found.comments.map((x: { id: string }) => x.id)).not.toContain(other);
    expect(found.approvals ?? []).toHaveLength(0);
    expect((await client(app, guest).put('/api/projects/' + pid + '/links', { opId: op(), from: { kind: 'comment', id: cid }, to: { kind: 'decision', id: decision }, on: true })).status).toBe(403);
    const events = await db.select().from(schema.event).where(and(eq(schema.event.entityId, other), eq(schema.event.type, 'link.changed')));
    expect(events.length).toBeGreaterThan(0); expect(events.every(e => e.taskId === hidden)).toBe(true);
  });
  it('öffnen und lösen betrifft exakt den ausgewählten Kommentar, auch außerhalb der letzten Seite', async () => {
    await db.update(schema.comment).set({ createdAt: new Date('2020-01-01') }).where(eq(schema.comment.id, cid));
    const result = await a().get('/api/tasks/' + tid + '/comments?commentId=' + cid);
    expect(result.data.items.map((x: { id: string }) => x.id)).toEqual([cid]);
    expect((await a().get('/api/tasks/' + tid + '/comments?commentId=' + other)).data.items).toEqual([]);
    expect((await link('comment', other, false)).status).toBe(200);
    expect((await links(admin, 'comment', other)).data.items).toHaveLength(0);
  });
  it('verhindert fremde Projekte und ausgeblendete gelöschte Kommentare als Ziele', async () => {
    const p = (await a().post('/api/workspaces/' + ws + '/projects', { opId: op(), name: 'Anderswo' })).data.id;
    const task = (await a().post('/api/projects/' + p + '/tasks', { opId: op(), title: 'Fremd' })).data.id;
    const foreign = (await a().post('/api/tasks/' + task + '/comments', { opId: op(), body: 'Fremder Kommentar' })).data.id;
    expect((await link('comment', foreign)).status).toBe(404);
    expect((await a().del('/api/comments/' + other, { opId: op() })).status).toBe(200);
    expect((await link('comment', other)).status).toBe(404);
    expect((await links(admin, 'comment', other)).status).toBe(404);
    const draft = await a().post('/api/projects/' + pid + '/decisions', { opId: op(), id: randomUUID(), question: 'Newsletter Entwurf', responsibleId: member.id, open: false });
    expect(draft.status).toBe(201); expect(draft.data.state).toBe('draft');
    const search = (await a().get('/api/search?project=' + pid + '&q=Newsletter')).data;
    expect(search.comments.map((x: { id: string }) => x.id)).not.toContain(other);
    expect(search.decisions.map((x: { id: string }) => x.id)).not.toContain(draft.data.id);
  });
});
