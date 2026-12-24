import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { unzipSync } from 'fflate';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * 0.153 (ADR 0155): Collective actions – move with a free name instead of a silent version, readership only
 * with confirmation, partial result with reasons, repetition the same; wastepaper basket with return path; ZIP
 * with unique paths and rights on retrieval.
 */
dbDescribe('Files: Collecting actions', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let pid: string;
  let ziel: string;
  let intern: string;
  const as = (u: User) => client(app, u.cookie);
  const upload = async (name: string, folder?: string, body = `${name} ${randomUUID()}`) => {
    const r = await app.request(`/api/projects/${pid}/files?opId=${op()}${folder ? `&folder=${folder}` : ''}`, {
      method: 'POST',
      headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'content-type': 'text/plain', 'x-file-name': encodeURIComponent(name), 'x-werft-upload': '1' },
      body,
    });
    expect(r.status).toBeLessThan(300);
    return ((await r.json()) as { file: { id: string } }).file.id;
  };
  const move = (u: User, body: Record<string, unknown>) => as(u).post(`/api/projects/${pid}/files/move`, { opId: op(), ...body });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    const p = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe' })).data;
    pid = p.id;
    const full = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: full.version, patch: { tools: ['files'] } });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const area = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Technik' })).data;
    await as(ana).patch(`/api/areas/${area.id}`, { opId: op(), expectedVersion: area.version, patch: { visibility: 'team' } });
    intern = (await as(ana).post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Intern', areaId: area.id })).data.id;
    ziel = (await as(ana).post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Ziel' })).data.id;
  });

  it('Moving: free name instead of silent version, lies-sin-there counts as unchanged, disappeared with reason', async () => {
    const a = await upload('Plan.txt');
    const b = await upload('Notiz.txt');
    await upload('Plan.txt', ziel);
    const c = await upload('Schon da.txt', ziel);
    const gone = randomUUID();
    const pv = (await move(ben, { fileIds: [a, b, c, gone], folderId: ziel, dryRun: true })).data;
    expect(pv.move).toEqual([
      { id: b, name: 'Notiz.txt', newName: null },
      { id: a, name: 'Plan.txt', newName: 'Plan (2).txt' },
    ]);
    expect(pv).toMatchObject({ unchanged: 1, skipped: [{ id: gone, reason: 'gone' }], targetPath: ['Ziel'], wider: false });
    const opId = op();
    const r = await as(ben).post(`/api/projects/${pid}/files/move`, { opId, fileIds: [a, b, c, gone], folderId: ziel, expectedPlan: pv.planKey });
    expect(r.data).toMatchObject({ changed: 2, unchanged: 1, skipped: [{ id: gone }], renamed: [{ id: a, newName: 'Plan (2).txt' }] });
    const again = await as(ben).post(`/api/projects/${pid}/files/move`, { opId, fileIds: [a, b, c, gone], folderId: ziel, expectedPlan: pv.planKey });
    expect(again.data).toEqual(r.data);
    const names = ((await as(ben).get(`/api/projects/${pid}/files?folder=${ziel}`)).data.files as { name: string }[]).map((f) => f.name).sort();
    expect(names).toEqual(['Notiz.txt', 'Plan (2).txt', 'Plan.txt', 'Schon da.txt']);
    // Obsolete plan
    expect((await move(ben, { fileIds: [a], folderId: null, expectedPlan: pv.planKey })).status).toBe(409);
  });

  it('Readership: from a team area in “General” only with confirmation; hidden files remain unaffected', async () => {
    const geheim = await upload('Vertrag.txt', intern);
    const pv = (await move(ana, { fileIds: [geheim], folderId: ziel, dryRun: true })).data;
    expect(pv).toMatchObject({ wider: true, newReaders: 1 });
    expect((await move(ana, { fileIds: [geheim], folderId: ziel, expectedPlan: pv.planKey })).status).toBe(422);
    expect((await move(ana, { fileIds: [geheim], folderId: ziel, expectedPlan: pv.planKey, allowWider: true })).data.changed).toBe(1);
    // Ben does not see "internal": target unknown, foreign file skipped
    expect((await move(ben, { fileIds: [geheim], folderId: intern, dryRun: true })).status).toBe(422);
    await move(ana, { fileIds: [geheim], folderId: intern });
    expect((await move(ben, { fileIds: [geheim], folderId: null, dryRun: true })).data).toMatchObject({ move: [], skipped: [{ id: geheim, reason: 'gone' }] });
  });

  it('Trash: number and size, return restores (free name), repetition equal', async () => {
    const x = await upload('Alt.txt', undefined, 'x'.repeat(100));
    const y = await upload('Alt 2.txt', undefined, 'y'.repeat(50));
    const opId = op();
    const r = await as(ana).post(`/api/projects/${pid}/files/trash-many`, { opId, fileIds: [x, y] });
    expect(r.data).toMatchObject({ changed: 2, unchanged: 0, bytes: 150 });
    expect((await as(ana).post(`/api/projects/${pid}/files/trash-many`, { opId, fileIds: [x, y] })).data).toEqual(r.data);
    expect((await as(ana).post(`/api/projects/${pid}/files/trash-many`, { opId: op(), fileIds: [x] })).data).toMatchObject({ changed: 0, unchanged: 1 });
    await upload('Alt.txt'); // Name now newly assigned
    const back = await as(ana).post(`/api/projects/${pid}/files/trash-many`, { opId: op(), fileIds: [x, y], restore: true });
    expect(back.data).toMatchObject({ changed: 2 });
    expect((await as(ana).get(`/api/files/${x}`)).data).toMatchObject({ name: 'Alt (2).txt', deletedAt: null });
  });

  it('ZIP: clear paths, only visible when retrieved', async () => {
    const all = (await as(ana).get(`/api/projects/${pid}/files/query?scope=project&limit=200`)).data.files as { id: string; name: string }[];
    const ids = all.map((f) => f.id).join(',');
    const r = await app.request(`/api/projects/${pid}/files/zip?ids=${ids}`, { headers: { cookie: ana.cookie } });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('application/zip');
    const entries = Object.keys(unzipSync(new Uint8Array(await r.arrayBuffer()))).sort();
    expect(entries).toContain('Intern/Vertrag.txt');
    expect(entries).toContain('Ziel/Plan.txt');
    expect(entries).toContain('Ziel/Plan (2).txt');
    expect(new Set(entries.map((e) => e.toLowerCase())).size).toBe(entries.length);
    // Ben: hidden file missing, header calls the number
    const rb = await app.request(`/api/projects/${pid}/files/zip?ids=${ids}`, { headers: { cookie: ben.cookie } });
    const benEntries = Object.keys(unzipSync(new Uint8Array(await rb.arrayBuffer())));
    expect(benEntries).not.toContain('Intern/Vertrag.txt');
    expect(Number(rb.headers.get('x-werft-skipped'))).toBe(1);
    expect((await app.request(`/api/projects/${pid}/files/zip?ids=kaputt`, { headers: { cookie: ana.cookie } })).status).toBe(400);
  });
});
