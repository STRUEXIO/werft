import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Tpl = { id: string; name: string; member: boolean; release: { version: number } | null; draftId: string | null };

/**
 * ADR 0104: Own templates – draft (editable project) and published, unchangeable version separately.
 */
dbDescribe('Own templates: draft and published version', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User; // Management of the draft
  let ben: User; // Workspace
  let draft: string;
  const as = (u: User) => client(app, u.cookie);
  const list = async (u: User) => (await as(u).get(`/api/workspaces/${ws}/templates`)).data.items as Tpl[];
  const useTpl = async (u: User, id: string, name: string) => (await as(u).post(`/api/projects/${id}/duplicate`, { opId: op(), name, include: {} })).data.id as string;
  const titles = async (u: User, pid: string) => ((await as(u).get(`/api/projects/${pid}/tasks?state=open`)).data.items as { title: string }[]).map((t) => t.title).sort();

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    draft = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommerfest-Vorlage' })).data.id;
    await as(ana).post(`/api/projects/${draft}/tasks`, { opId: op(), title: 'Genehmigung beantragen' });
    // older type: the project itself is offered
    const p = (await as(ana).get(`/api/projects/${draft}`)).data;
    await as(ana).patch(`/api/projects/${draft}`, { opId: op(), expectedVersion: p.version, patch: { template: true } });
  });

  it('Publishing: fixed version without members; draft remains editable and only works with new version', async () => {
    expect((await as(ben).post(`/api/projects/${draft}/template-release`, { opId: op() })).status).toBe(404);
    const r1 = await as(ana).post(`/api/projects/${draft}/template-release`, { opId: op() });
    expect(r1.status).toBe(201);
    expect(r1.data.version).toBe(1);
    const rel1 = r1.data.id as string;
    // List: only the version (the draft is no longer offered itself)
    const l1 = await list(ben);
    expect(l1.map((x) => [x.id, x.release?.version])).toEqual([[rel1, 1]]);
    expect(l1[0]).toMatchObject({ member: false, draftId: null });
    expect((await list(ana))[0]!.draftId).toBe(draft);
    expect((await as(ana).get(`/api/projects/${draft}`)).data).toMatchObject({ template: false, templateRelease: { version: 1 } });
    // unchangeable: no one is a member of the version
    expect((await as(ana).get(`/api/projects/${rel1}`)).status).toBe(404);
    expect((await as(ana).post(`/api/projects/${rel1}/tasks`, { opId: op(), title: 'x' })).status).toBe(404);
    // Amendment of the draft: the version remains as it is
    await as(ana).post(`/api/projects/${draft}/tasks`, { opId: op(), title: 'Getränke bestellen' });
    const p1 = await useTpl(ben, rel1, 'Sommerfest 2027');
    expect(await titles(ben, p1)).toEqual(['Genehmigung beantragen']);
    // new version: old is archived, new contains the change
    const r2 = await as(ana).post(`/api/projects/${draft}/template-release`, { opId: op() });
    expect(r2.data.version).toBe(2);
    expect((await list(ben)).map((x) => x.release?.version)).toEqual([2]);
    const p2 = await useTpl(ben, r2.data.id, 'Sommerfest 2028');
    expect(await titles(ben, p2)).toEqual(['Genehmigung beantragen', 'Getränke bestellen']);
    // Projects already created remain unaffected
    expect(await titles(ben, p1)).toEqual(['Genehmigung beantragen']);
  });

  it('No longer offering: version disappears from the list, draft remains', async () => {
    expect((await as(ana).del(`/api/projects/${draft}/template-release`, {})).status).toBe(200);
    expect(await list(ben)).toEqual([]);
    expect((await as(ana).get(`/api/projects/${draft}`)).data).toMatchObject({ template: false, templateRelease: null });
  });
});
