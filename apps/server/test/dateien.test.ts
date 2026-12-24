import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/**
 * Paket P11 „Dateien“: Ablage mit Ordnern, Hochladen, Fassungen (gleicher Name = neue Fassung), Umbenennen und
 * Verschieben, Papierkorb mit Frist, Ordner auflösen, Verknüpfung mit Aufgaben, Anhänge in der Ablage, Suche,
 * Projektgrenzen.
 */
dbDescribe('Dateien', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: { cookie: string; id: string };
  let ben: { cookie: string; id: string };
  let pid: string;
  let otherPid: string;
  const c = () => client(app, ana.cookie);
  const b = () => client(app, ben.cookie);
  const put = (cookie: string, url: string, name: string, body: string, type = 'text/plain', opId = op()) =>
    Promise.resolve(
      app.request(`${url}${url.includes('?') ? '&' : '?'}opId=${opId}`, {
        method: 'POST',
        headers: { cookie, origin: 'http://localhost:3999', 'content-type': type, 'x-file-name': encodeURIComponent(name), 'x-werft-upload': '1' },
        body,
      }),
    ).then(async (r) => ({ status: r.status, data: await r.json() }));
  const list = async (folder?: string) => (await c().get(`/api/projects/${pid}/files${folder ? `?folder=${folder}` : ''}`)).data;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await c().post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommercamp' })).data.id;
    otherPid = (await b().post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Fremd' })).data.id;
  });

  it('hochladen; gleicher Name im selben Ordner = neue Fassung, Wiederholung legt nichts doppelt an', async () => {
    const opId = op();
    const r1 = await put(ana.cookie, `/api/projects/${pid}/files`, 'Angebot.txt', 'Fassung eins', 'text/plain', opId);
    expect(r1.status).toBe(201);
    expect(r1.data).toMatchObject({ newVersion: false, file: { name: 'Angebot.txt', versionNumber: 1, versionCount: 1, size: 12 } });
    const again = await put(ana.cookie, `/api/projects/${pid}/files`, 'Angebot.txt', 'Fassung eins', 'text/plain', opId);
    expect(again.data.file.id).toBe(r1.data.file.id);
    // Briefing AF21: gleicher Name allein ersetzt nichts – ohne Angabe 409 mit der vorhandenen Datei
    const ask = await put(ana.cookie, `/api/projects/${pid}/files`, 'angebot.TXT', 'Fassung zwei!', 'text/plain');
    expect(ask.status).toBe(409);
    expect(ask.data).toMatchObject({ code: 'same_name', current: { id: r1.data.file.id, versionNumber: 1 } });
    const r2 = await put(ana.cookie, `/api/projects/${pid}/files?same=version`, 'angebot.TXT', 'Fassung zwei!', 'text/plain');
    expect(r2.data).toMatchObject({ newVersion: true, file: { id: r1.data.file.id, versionNumber: 2, versionCount: 2 } });
    expect((await list()).files).toHaveLength(1);

    // Fassungen: Inhalt je Fassung abrufbar, ältere wiederherstellbar
    const versions = (await c().get(`/api/files/${r1.data.file.id}/versions`)).data.items;
    expect(versions.map((v: { number: number; current: boolean }) => `${v.number}:${v.current}`)).toEqual(['2:true', '1:false']);
    const old = await app.request(`/api/files/${r1.data.file.id}/download?version=${versions[1].id}`, { headers: { cookie: ana.cookie } });
    expect(await old.text()).toBe('Fassung eins');
    expect(old.headers.get('content-disposition')).toContain('attachment');
    // Audit F01: eine bestimmte Fassung darf lange gecacht werden, die aktuelle nie ohne Nachfrage
    expect(old.headers.get('cache-control')).toContain('immutable');
    const latest = await app.request(`/api/files/${r1.data.file.id}/download?v=${r2.data.file.version}`, { headers: { cookie: ana.cookie } });
    expect(await latest.text()).toBe('Fassung zwei!');
    expect(latest.headers.get('cache-control')).toBe('private, no-cache');
    const back = await c().post(`/api/files/${r1.data.file.id}/versions/${versions[1].id}/restore`, { opId: op() });
    expect(back.data.versionNumber).toBe(1);
    const cur = await app.request(`/api/files/${r1.data.file.id}/download`, { headers: { cookie: ana.cookie } });
    expect(await cur.text()).toBe('Fassung eins');
  });

  it('Ordner: anlegen, Dateien hinein, umbenennen, verschieben (ohne Zyklus), Namenskonflikt abgelehnt', async () => {
    const a = (await c().post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Anmeldungen' })).data;
    const sub = (await c().post(`/api/projects/${pid}/folders`, { opId: op(), name: '2026', parentId: a.id })).data;
    const f = (await put(ana.cookie, `/api/projects/${pid}/files?folder=${sub.id}`, 'Liste.txt', 'x')).data.file;
    expect(f.folderId).toBe(sub.id);
    expect((await list(sub.id)).files.map((x: { name: string }) => x.name)).toEqual(['Liste.txt']);
    expect((await c().patch(`/api/folders/${a.id}`, { opId: op(), expectedVersion: a.version, patch: { parentId: sub.id } })).status).toBe(422);
    const moved = await c().patch(`/api/files/${f.id}`, { opId: op(), expectedVersion: f.version, patch: { folderId: null, name: 'Teilnehmende.txt' } });
    expect([moved.data.folderId, moved.data.name]).toEqual([null, 'Teilnehmende.txt']);
    expect((await c().patch(`/api/files/${f.id}`, { opId: op(), expectedVersion: moved.data.version, patch: { name: 'Angebot.txt' } })).status).toBe(422);
    expect((await c().patch(`/api/files/${f.id}`, { opId: op(), expectedVersion: 1, patch: { name: 'Z.txt' } })).status).toBe(409);
  });

  it('Ordner auflösen: Inhalt wandert eine Ebene nach oben, gleichnamige bekommen einen Zusatz', async () => {
    const box = (await c().post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Kiste' })).data;
    await put(ana.cookie, `/api/projects/${pid}/files?folder=${box.id}`, 'Angebot.txt', 'aus der Kiste');
    await c().post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Innen', parentId: box.id });
    const d = await c().del(`/api/folders/${box.id}`, { opId: op() });
    expect(d.data).toEqual({ moved: 1 });
    const root = await list();
    expect(root.files.map((x: { name: string }) => x.name)).toContain('Angebot (2).txt');
    expect(root.folders.find((x: { name: string }) => x.name === 'Innen').parentId).toBeNull();
    expect(root.folders.some((x: { name: string }) => x.name === 'Kiste')).toBe(false);
  });

  it('Papierkorb: löschen, zurückholen (Name frei halten), nach der Frist endgültig weg', async () => {
    const f = (await put(ana.cookie, `/api/projects/${pid}/files`, 'Weg.txt', 'bald weg')).data.file;
    await c().del(`/api/files/${f.id}`, { opId: op() });
    expect((await list()).files.some((x: { id: string }) => x.id === f.id)).toBe(false);
    expect((await list()).trashCount).toBe(1);
    await put(ana.cookie, `/api/projects/${pid}/files`, 'Weg.txt', 'neue Datei gleichen Namens');
    const back = await c().post(`/api/files/${f.id}/restore`, { opId: op() });
    expect(back.data.name).toBe('Weg (2).txt');
    await c().del(`/api/files/${f.id}`, { opId: op() });
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq, sql } = await import('drizzle-orm');
    const { purgeTrash } = await import('../src/modules/files/service.js');
    expect(await purgeTrash(30)).toBe(0);
    await db.update(schema.file).set({ deletedAt: sql`now() - interval '31 days'` }).where(eq(schema.file.id, f.id));
    expect(await purgeTrash(30)).toBe(1);
    expect((await c().get(`/api/files/${f.id}`)).status).toBe(404);
    expect((await list()).trashCount).toBe(0);
  });

  it('mit Aufgaben verknüpfen; Anhänge an Aufgaben erscheinen in der Ablage', async () => {
    const t = (await c().post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Busse buchen' })).data;
    const f = (await list()).files.find((x: { name: string }) => x.name === 'Angebot.txt');
    const l = await c().put(`/api/files/${f.id}/links`, { opId: op(), taskId: t.id, on: true });
    expect(l.data.taskIds).toEqual([t.id]);
    expect((await c().get(`/api/tasks/${t.id}/files`)).data.items.map((x: { name: string }) => x.name)).toEqual(['Angebot.txt']);
    const foreignTask = (await b().post(`/api/projects/${otherPid}/tasks`, { opId: op(), title: 'Fremd' })).data;
    expect((await c().put(`/api/files/${f.id}/links`, { opId: op(), taskId: foreignTask.id, on: true })).status).toBe(422);
    await put(ana.cookie, `/api/tasks/${t.id}/attachments`, 'Foto.png', 'png', 'image/png');
    const att = (await c().get(`/api/projects/${pid}/files/attachments`)).data.items;
    expect(att).toEqual([expect.objectContaining({ name: 'Foto.png', taskTitle: 'Busse buchen' })]);
    expect((await list()).attachmentCount).toBe(1);
  });

  it('Suche findet Dateien nur bei zugeschalteter Ablage; Projektgrenzen', async () => {
    let s = (await c().get('/api/search?q=Angebot')).data;
    expect(s.files).toEqual([]);
    const p = (await c().get(`/api/projects/${pid}`)).data;
    await c().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['files'] } });
    s = (await c().get('/api/search?q=Angebot')).data;
    expect(s.files.map((x: { name: string }) => x.name).sort()).toEqual(['Angebot (2).txt', 'Angebot.txt']);
    expect((await b().get('/api/search?q=Angebot')).data.files).toEqual([]);
    const f = s.files[0];
    expect((await b().get(`/api/files/${f.id}`)).status).toBe(404);
    expect((await b().get(`/api/files/${f.id}/download`)).status).toBe(404);
    expect((await b().get(`/api/projects/${pid}/files`)).status).toBe(404);
    expect((await put(ben.cookie, `/api/projects/${pid}/files`, 'x.txt', 'x')).status).toBe(404);
  });
  it('Briefing AF21: gleicher Name bewusst als eigene Datei – „Name (2)“, keine neue Fassung', async () => {
    const folder = (await c().post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Entwürfe' })).data;
    const one = await put(ana.cookie, `/api/projects/${pid}/files?folder=${folder.id}`, 'Plan.txt', 'eins', 'text/plain');
    const own = await put(ana.cookie, `/api/projects/${pid}/files?folder=${folder.id}&same=new`, 'plan.txt', 'zwei', 'text/plain');
    expect(own.data).toMatchObject({ newVersion: false, file: { name: 'plan (2).txt', versionNumber: 1 } });
    expect(own.data.file.id).not.toBe(one.data.file.id);
    expect((await put(ana.cookie, `/api/projects/${pid}/files?folder=${folder.id}&same=egal`, 'Plan.txt', 'x', 'text/plain')).status).toBe(400);
  });
});
