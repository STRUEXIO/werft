import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

dbDescribe('Versioned note and file area moves', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, cookie: string, pid: string, source: string, target: string, privateArea: string;
  let other: { cookie: string; id: string };
  const api = () => client(app, cookie);
  const folders = async () => (await api().get(`/api/projects/${pid}/files`)).data.folders as { id: string; areaId: string | null; parentId: string | null; version: number }[];
  const page = async (title: string, parentId?: string) => (await api().post(`/api/projects/${pid}/pages`, { opId: op(), title, ...(parentId ? { parentId } : { areaId: source }) })).data;
  const folder = async (name: string, parentId?: string, areaId = source) => (await api().post(`/api/projects/${pid}/folders`, { opId: op(), name, parentId: parentId ?? null, areaId })).data;
  const text = async (name: string, folderId: string | null) => (await api().post(`/api/projects/${pid}/files/text`, { opId: op(), name, folderId, content: 'Keep this content' })).data.file;
  const move = (kind: string, item: { id: string; version: number }, extra = {}) => api().post(`/api/${kind}/${item.id}/area-move`, { opId: op(), expectedVersion: item.version, sourceAreaId: source, areaId: target, ...extra });
  beforeAll(async () => {
    await resetDatabase(); app = await makeApp(); const setup = await setupInstance(app); cookie = setup.cookie;
    pid = (await api().post(`/api/workspaces/${setup.workspaceId}/projects`, { opId: op(), name: 'Material' })).data.id;
    source = (await api().post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Drafts' })).data.id;
    target = (await api().post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Published' })).data.id;
    privateArea = (await api().post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Mine', private: true })).data.id;
    other = await inviteNewUser(app, cookie, setup.workspaceId, 'reader@werft.test');
    await api().post(`/api/projects/${pid}/members`, { opId: op(), userId: other.id });
  });
  it('moves a note subtree, retaining IDs, comments and descendants; replays once and restores its parent', async () => {
    const root = await page('Root'), child = await page('Child', root.id), leaf = await page('Leaf', child.id);
    const comment = await api().post(`/api/pages/${leaf.id}/comments`, { opId: op(), id: randomUUID(), body: 'Preserved comment' }); expect(comment.status).toBe(201);
    const input = { opId: op(), expectedVersion: child.version, sourceAreaId: source, areaId: target };
    const moved = await api().post(`/api/pages/${child.id}/area-move`, input); expect(moved.status).toBe(200);
    expect(moved.data).toMatchObject({ id: child.id, parentId: null, areaId: target });
    expect((await api().get(`/api/pages/${leaf.id}`)).data).toMatchObject({ id: leaf.id, parentId: child.id, areaId: target });
    expect((await api().get(`/api/pages/${root.id}`)).data.areaId).toBe(source);
    expect((await api().post(`/api/pages/${child.id}/area-move`, input)).data).toEqual(moved.data);
    expect((await api().get(`/api/pages/${leaf.id}/comments`)).data.items).toHaveLength(1);
    expect((await move('pages', moved.data, { sourceAreaId: target, areaId: source, parentId: root.id })).status).toBe(200);
    expect((await api().get(`/api/pages/${child.id}`)).data.parentId).toBe(root.id);
  });
  it('moves a nested folder with descendants and file versions, leaving its former parent alone', async () => {
    const root = await folder('Parent'), child = await folder('Child', root.id), leaf = await folder('Nested', child.id), file = await text('keep.txt', leaf.id);
    expect(file).toBeTruthy(); const result = await move('folders', child); expect(result.status).toBe(200);
    const all = await folders(); expect(all.find(f => f.id === child.id)).toMatchObject({ parentId: null, areaId: target });
    expect(all.find(f => f.id === leaf.id)?.areaId).toBe(target); expect(all.find(f => f.id === root.id)?.areaId).toBe(source);
    const after = await api().get(`/api/files/${file.id}`); expect(after.data).toMatchObject({ id: file.id, folderId: leaf.id, versionCount: file.versionCount });
    expect((await api().get(`/api/files/${file.id}/text`)).data.content).toBe('Keep this content');
  });
  it('rejects stale versions and inherited area changes instead of overwriting concurrent work', async () => {
    const note = await page('Version'); expect((await move('pages', { ...note, version: 999 })).status).toBe(409);
    const parent = await page('Ancestor'), child = await page('Inherited', parent.id);
    expect((await move('pages', parent)).status).toBe(200);
    expect((await move('pages', child)).status).toBe(422);
    const f = await folder('Version'); expect((await move('folders', { ...f, version: 999 })).status).toBe(409);
  });
  it('creates an empty-area destination folder and moves a file atomically and idempotently', async () => {
    const empty = (await api().post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Empty' })).data.id;
    const from = await folder('Atomic source'), file = await text('atomic.txt', from.id), id = randomUUID();
    const input = { opId: op(), expectedVersion: file.version, sourceAreaId: source, areaId: empty, folderId: id, createFolder: { name: 'Materials' } };
    const result = await api().post(`/api/files/${file.id}/area-move`, input); expect(result.status).toBe(200); expect(result.data.folderId).toBe(id);
    expect((await api().post(`/api/files/${file.id}/area-move`, input)).data).toEqual(result.data);
    expect((await folders()).filter(f => f.areaId === empty)).toHaveLength(1);
  });
  it('rolls back rejected folder creation and rejects a destination that moved to another area', async () => {
    const from = await folder('Failure source'), file = await text('failure.txt', from.id);
    const before = await folders();
    expect((await move('files', { ...file, version: 999 }, { areaId: privateArea, folderId: randomUUID(), createFolder: { name: 'No orphan' } })).status).toBe(409);
    expect(await folders()).toEqual(before);
    const wrong = await folder('Wrong area');
    expect((await move('files', file, { folderId: wrong.id })).status).toBe(422);
    expect((await api().get(`/api/files/${file.id}`)).data.folderId).toBe(from.id);
  });
  it('never overwrites same-name files and leaves both versions intact', async () => {
    const from = await folder('Names source'), to = await folder('Names target', undefined, target);
    const file = await text('same.txt', from.id), existing = await text('same.txt', to.id);
    expect((await move('files', file, { folderId: to.id })).status).toBe(422);
    expect((await api().get(`/api/files/${file.id}`)).data.folderId).toBe(from.id);
    expect((await api().get(`/api/files/${existing.id}`)).data.versionCount).toBe(existing.versionCount);
  });
  it('keeps moved private subtrees hidden from other members, including their files and comments', async () => {
    const root = await page('Secret'), child = await page('Secret child', root.id);
    const comment = await api().post(`/api/pages/${child.id}/comments`, { opId: op(), id: randomUUID(), body: 'Private note comment' }); expect(comment.status).toBe(201);
    expect((await move('pages', root, { areaId: privateArea })).status).toBe(200);
    const { db, schema } = await import('../src/platform/db/index.js');
    const events = await db.select().from(schema.event).where(eq(schema.event.scopeId, pid));
    expect(events.filter(e => (e.payload as { pageId?: string })?.pageId === child.id).every(e => e.areaId === privateArea)).toBe(true);
    expect((await client(app, other.cookie).get(`/api/pages/${child.id}`)).status).toBe(404);
    const f = await folder('Private files'), file = await text('secret.txt', f.id);
    const fileComment = await api().post(`/api/files/${file.id}/comments`, { opId: op(), id: randomUUID(), body: 'Private file comment' }); expect(fileComment.status).toBe(201);
    expect((await move('folders', f, { areaId: privateArea })).status).toBe(200);
    const after = await db.select().from(schema.event).where(eq(schema.event.scopeId, pid));
    const comments = after.filter(e => e.entityId === fileComment.data.id);
    expect(comments.length).toBeGreaterThan(0); expect(comments.every(e => e.areaId === privateArea)).toBe(true);
    expect(JSON.stringify((await client(app, other.cookie).get(`/api/projects/${pid}/activity`)).data)).not.toContain('secret.txt');
    expect((await client(app, other.cookie).get(`/api/files/${file.id}`)).status).toBe(404);
  });
  it('blocks guests and unknown targets without changing source content', async () => {
    const note = await page('Permissions');
    expect((await move('pages', note, { areaId: randomUUID() })).status).toBe(422);
    const invitation = await api().post(`/api/projects/${pid}/guests`, { opId: op(), email: 'guest-area@extern.test', access: 'edit', wholeProject: true, areaIds: [] });
    const token = invitation.data.acceptUrl.split('/').pop();
    const accepted = await client(app).post(`/api/invitations/${token}/accept`, { name: 'Guest', password: 'geheim-1234' });
    const result = await client(app, cookieFrom(accepted.res)).post(`/api/pages/${note.id}/area-move`, { opId: op(), expectedVersion: note.version, sourceAreaId: source, areaId: target });
    expect(result.status).toBe(403); expect((await api().get(`/api/pages/${note.id}`)).data.areaId).toBe(source);
  });
  it('serialises simultaneous empty-area drops and keeps the losing file at its source', async () => {
    const empty = (await api().post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Concurrent' })).data.id;
    const from = await folder('Concurrent source');
    const first = await text('first.txt', from.id), second = await text('second.txt', from.id);
    const results = await Promise.all([first, second].map(item => move('files', item, { areaId: empty, folderId: randomUUID(), createFolder: { name: 'Materials' } })));
    expect(results.map(r => r.status).sort()).toEqual([200, 422]);
    expect((await folders()).filter(f => f.areaId === empty)).toHaveLength(1);
    const locations = await Promise.all([first, second].map(item => api().get(`/api/files/${item.id}`)));
    expect(locations.filter(r => r.data.folderId === from.id)).toHaveLength(1);
  });
  it('rejects restoration to an ancestor that moved meanwhile and prevents cycles', async () => {
    const parent = await page('Restore parent'), child = await page('Restore child', parent.id);
    const moved = await move('pages', child); expect(moved.status).toBe(200);
    expect((await move('pages', moved.data, { sourceAreaId: target, areaId: source, parentId: child.id })).status).toBe(422);
    expect((await move('pages', parent, { areaId: privateArea })).status).toBe(200);
    expect((await move('pages', moved.data, { sourceAreaId: target, areaId: source, parentId: parent.id })).status).toBe(422);
    expect((await api().get(`/api/pages/${child.id}`)).data.areaId).toBe(target);
  });
});

