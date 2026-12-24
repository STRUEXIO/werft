import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { beforeAll, expect, it } from 'vitest';
import { db, schema } from '../src/platform/db/index.js';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Audit F10: Referring back to a task -- which topic, response or chat message it came from, and which pages
 * link to it -- only visible, only from connected tools.
 */
dbDescribe('Linking of a task (audit F10)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User;
  let ben: User;
  let pid: string;
  let task: string;
  const as = (u: User) => client(app, u.cookie);
  const links = async (u: User, id = task) => ((await as(u).get(`/api/tasks/${id}/links`)).data.items as { kind: string; title: string }[]).map((x) => `${x.kind}:${x.title}`).sort();
  const project = async () => (await as(ana).get(`/api/projects/${pid}`)).data;
  const tools = async (list: string[]) => as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: (await project()).version, patch: { tools: list } });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Tag der offenen Werft' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    await tools(['docs', 'talk']);
    const topic = randomUUID();
    await as(ana).post(`/api/projects/${pid}/topics`, { opId: op(), id: topic, title: 'Catering', body: 'Wer kümmert sich?' });
    task = (await as(ana).post(`/api/topics/${topic}/task`, { opId: op(), title: 'Catering anfragen' })).data.task.id;
    // Page with task link (as the editor writes it)
    const page = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), id: randomUUID(), title: 'Ablaufplan' })).data.id;
    await db.update(schema.docContent).set({ html: `<p><a href="/p/${pid}?aufgabe=${task}">Catering</a></p>` }).where(eq(schema.docContent.pageId, page));
    // Page in a team area without Ben
    const area = randomUUID();
    await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), id: area, name: 'Leitung' });
    const secret = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), id: randomUUID(), title: 'Budget', areaId: area })).data.id;
    await db.update(schema.docContent).set({ html: `<p><a href="/p/${pid}?aufgabe=${task}">Catering</a></p>` }).where(eq(schema.docContent.pageId, secret));
    const a = (await as(ana).get(`/api/projects/${pid}/areas`)).data.items[0];
    await as(ana).patch(`/api/areas/${area}`, { opId: op(), expectedVersion: a.version, patch: { visibility: 'team' } });
  });

  it('Origin and linking pages, in the access area', async () => {
    expect(await links(ana)).toEqual(['page:Ablaufplan', 'page:Budget', 'topic:Catering']);
    expect(await links(ben)).toEqual(['page:Ablaufplan', 'topic:Catering']);
  });

  it('hidden tools do not deliver anything; foreign task 404', async () => {
    await tools(['talk']);
    expect(await links(ana)).toEqual(['topic:Catering']);
    await tools([]);
    expect(await links(ana)).toEqual([]);
    await tools(['docs', 'talk']);
    expect((await as(ana).get(`/api/tasks/${randomUUID()}/links`)).status).toBe(404);
  });

  it('Link: Task ↔ Page ↔ Topic in both directions; File ↔ Task via filing; Solve', async () => {
    await tools(['docs', 'talk', 'files']);
    const page = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), id: randomUUID(), title: 'Entscheidung Caterer' })).data.id;
    const topic = randomUUID();
    await as(ana).post(`/api/projects/${pid}/topics`, { opId: op(), id: topic, title: 'Caterer wählen', body: 'Angebote?' });
    const up = await app.request(`/api/projects/${pid}/files?opId=${op()}`, {
      method: 'POST',
      headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'content-type': 'text/plain', 'x-file-name': 'Angebot.txt', 'x-werft-upload': '1' },
      body: 'Angebot',
    });
    const fileId = (await up.json()).file.id;
    const link = (u: User, from: object, to: object, on = true) => as(u).put(`/api/projects/${pid}/links`, { opId: op(), from, to, on });
    const items = async (u: User, kind: string, id: string) => ((await as(u).get(`/api/projects/${pid}/links?kind=${kind}&id=${id}`)).data.items as { kind: string; title: string }[]).map((x) => `${x.kind}:${x.title}`);
    const opId = op();
    expect((await as(ana).put(`/api/projects/${pid}/links`, { opId, from: { kind: 'task', id: task }, to: { kind: 'page', id: page }, on: true })).status).toBe(200);
    expect((await as(ana).put(`/api/projects/${pid}/links`, { opId, from: { kind: 'task', id: task }, to: { kind: 'page', id: page }, on: true })).status).toBe(200);
    // applied the other way around = same link
    await link(ben, { kind: 'page', id: page }, { kind: 'task', id: task });
    await link(ben, { kind: 'topic', id: topic }, { kind: 'page', id: page });
    await link(ana, { kind: 'file', id: fileId }, { kind: 'page', id: page });
    // W11: the task arose from the topic “Catering” – the topic is included in the list as an occasion
    expect(await items(ana, 'task', task)).toEqual(['page:Entscheidung Caterer', 'topic:Catering']);
    expect(await items(ana, 'page', page)).toEqual(['task:Catering anfragen', 'file:Angebot.txt', 'topic:Caterer wählen']);
    expect(await items(ben, 'topic', topic)).toEqual(['page:Entscheidung Caterer']);
    // File ↔ Task: about the filing, but appears in the common list
    expect((await link(ana, { kind: 'file', id: fileId }, { kind: 'task', id: task })).status).toBe(422);
    await as(ana).put(`/api/files/${fileId}/links`, { opId: op(), taskId: task, on: true });
    expect(await items(ana, 'file', fileId)).toEqual(['task:Catering anfragen', 'page:Entscheidung Caterer']);
    // with himself, unknown
    expect((await link(ana, { kind: 'page', id: page }, { kind: 'page', id: page })).status).toBe(422);
    expect((await link(ana, { kind: 'page', id: page }, { kind: 'topic', id: randomUUID() })).status).toBe(404);
    // Detach
    await link(ana, { kind: 'page', id: page }, { kind: 'task', id: task }, false);
    expect(await items(ana, 'task', task)).toEqual(['file:Angebot.txt', 'topic:Catering']);
    expect((await as(ana).get(`/api/projects/${pid}/links?kind=foo&id=${page}`)).status).toBe(400);
  });

  it('Limits: Hidden non-linkable and invisible; Trash; Guests not; Copy takes with', async () => {
    const pages = (await as(ana).get(`/api/projects/${pid}/pages`)).data.items as { id: string; title: string }[];
    const secret = pages.find((p) => p.title === 'Budget')!.id;
    const open = pages.find((p) => p.title === 'Ablaufplan')!.id;
    await as(ana).put(`/api/projects/${pid}/links`, { opId: op(), from: { kind: 'page', id: secret }, to: { kind: 'task', id: task }, on: true });
    await as(ana).put(`/api/projects/${pid}/links`, { opId: op(), from: { kind: 'page', id: open }, to: { kind: 'task', id: task }, on: true });
    const titles = async (u: User) => ((await as(u).get(`/api/projects/${pid}/links?kind=task&id=${task}`)).data.items as { title: string }[]).map((x) => x.title).sort();
    expect(await titles(ana)).toEqual(['Ablaufplan', 'Angebot.txt', 'Budget', 'Catering']);
    expect(await titles(ben)).toEqual(['Ablaufplan', 'Angebot.txt', 'Catering']);
    expect((await as(ben).put(`/api/projects/${pid}/links`, { opId: op(), from: { kind: 'page', id: secret }, to: { kind: 'task', id: task }, on: false })).status).toBe(404);
    // Recycle bin
    await as(ana).del(`/api/pages/${open}`, { opId: op() });
    expect(await titles(ana)).toEqual(['Angebot.txt', 'Budget', 'Catering']);
    // Copy: Link points to the copied content
    const copy = (await as(ana).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Kopie', include: {} })).data.id;
    const copied = (await as(ana).get(`/api/projects/${copy}/table?state=all`)).data.items.find((x: { title: string }) => x.title === 'Catering anfragen');
    const cl = ((await as(ana).get(`/api/projects/${copy}/links?kind=task&id=${copied.id}`)).data.items as { title: string; id: string }[]);
    expect(cl.map((x) => x.title).sort()).toEqual(['Angebot.txt', 'Budget']);
    expect(cl.some((x) => x.id === secret)).toBe(false);
  });
});

