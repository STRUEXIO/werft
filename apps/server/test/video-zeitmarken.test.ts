import { beforeAll, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/** ADR 0341: feedback at a point in time of a video – alone or with a spot on the frame */
dbDescribe('Rückmeldungen an Zeitpunkten', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, pid: string, fileId: string;
  let ana: { cookie: string; id: string };
  const c = () => client(app, ana.cookie);
  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const setup = await setupInstance(app);
    ana = await inviteNewUser(app, setup.cookie, setup.workspaceId, 'schnitt@werft.test');
    const p = (await c().post(`/api/workspaces/${setup.workspaceId}/projects`, { opId: op(), name: 'Imagefilm' })).data;
    pid = p.id;
    await c().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['files'] } });
    const video = readFileSync(new URL('../../../tests/e2e/fixtures/rohschnitt.webm', import.meta.url));
    const up = await app.request(`/api/projects/${pid}/files?opId=${op()}`, { method: 'POST', headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'x-werft-upload': '1', 'content-type': 'video/webm', 'x-file-name': 'Rohschnitt.webm' }, body: new Uint8Array(video) });
    expect(up.status).toBe(201);
    fileId = ((await up.json()) as { file: { id: string } }).file.id;
  });

  const post = (anchor: unknown, body = 'Logo zu früh') => c().post(`/api/files/${fileId}/comments`, { opId: op(), id: randomUUID(), body, anchor });

  it('Zeitpunkt allein und mit Stelle; auf Zehntel gerundet', async () => {
    const a = await post({ t: 42.345 });
    expect(a.status, JSON.stringify(a.data)).toBe(201);
    expect(a.data.anchor).toEqual({ t: 42.3 });
    const b = await post({ t: 3, x: 0.5, y: 0.2, w: 0.1, h: 0.1 }, 'Bauchbinde verrutscht');
    expect(b.status).toBe(201);
    expect(b.data.anchor).toMatchObject({ t: 3, x: 0.5 });
    const r = await c().post(`/api/files/${fileId}/comments/${b.data.id}/task`, { opId: op(), title: 'Bauchbinde korrigieren' });
    expect(r.status).toBe(201);
    const fb = (await c().get(`/api/tasks/${r.data.task.id}/feedback`)).data.items;
    expect(fb[0]).toMatchObject({ anchor: { t: 3 }, mime: 'video/webm' });
  });

  it('Download liefert Teilstücke (Spulen im Player)', async () => {
    const r = await app.request(`/api/files/${fileId}/download`, { headers: { cookie: ana.cookie, range: 'bytes=10-19' } });
    expect(r.status).toBe(206);
    expect(r.headers.get('content-range')).toMatch(/^bytes 10-19\/\d+$/);
    expect((await r.arrayBuffer()).byteLength).toBe(10);
    const full = await app.request(`/api/files/${fileId}/download`, { headers: { cookie: ana.cookie } });
    expect(full.status).toBe(200);
    expect(full.headers.get('accept-ranges')).toBe('bytes');
    await full.arrayBuffer();
    const bad = await app.request(`/api/files/${fileId}/download`, { headers: { cookie: ana.cookie, range: 'bytes=99999999-' } });
    expect(bad.status).toBe(416);
  });

  it('lehnt Unvollständiges ab', async () => {
    for (const anchor of [{ t: 5, page: 2 }, { x: 0.5 }, { t: -1 }, { t: 2, w: 0.1, h: 0.1 }, {}]) expect((await post(anchor)).status, JSON.stringify(anchor)).toBe(400);
  });
});

