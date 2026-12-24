import { beforeAll, expect, it } from 'vitest';
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/** ADR 0340: a marked spot on a plan becomes a task; the task shows the spot (anchor, version, image type) */
dbDescribe('Markierung als Aufgabe', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, pid: string;
  let ana: { cookie: string; id: string };
  const c = () => client(app, ana.cookie);
  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const setup = await setupInstance(app);
    ana = await inviteNewUser(app, setup.cookie, setup.workspaceId, 'plan@werft.test');
    const p = (await c().post(`/api/workspaces/${setup.workspaceId}/projects`, { opId: op(), name: 'Rohbau' })).data;
    pid = p.id;
    await c().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['files'] } });
  });

  it('Stelle auf dem Grundriss → Aufgabe; Aufgabe kennt Stelle, Fassung und Bildtyp', async () => {
    const png = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#ffffff' } }).png().toBuffer();
    const up = await app.request(`/api/projects/${pid}/files?opId=${op()}`, { method: 'POST', headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'x-werft-upload': '1', 'content-type': 'image/png', 'x-file-name': 'Grundriss.png' }, body: new Uint8Array(png) });
    const file = ((await up.json()) as { file: { id: string } }).file;
    const id = randomUUID();
    const anchor = { x: 0.4, y: 0.25 };
    expect((await c().post(`/api/files/${file.id}/comments`, { opId: op(), id, body: 'Riss im Estrich', anchor })).status).toBe(201);
    const r = await c().post(`/api/files/${file.id}/comments/${id}/task`, { opId: op(), title: 'Mangel: Riss im Estrich' });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    const fb = (await c().get(`/api/tasks/${r.data.task.id}/feedback`)).data.items;
    expect(fb).toHaveLength(1);
    expect(fb[0]).toMatchObject({ anchor, mime: 'image/png', fileName: 'Grundriss.png' });
    expect(fb[0].versionId).toBeTruthy();
    const comments = (await c().get(`/api/files/${file.id}/comments`)).data.items;
    expect(comments[0].task).toMatchObject({ title: 'Mangel: Riss im Estrich', done: false });
  });
});
